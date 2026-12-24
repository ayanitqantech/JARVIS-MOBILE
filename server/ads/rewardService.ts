import crypto from "node:crypto";
import type {
  RewardedAdSession,
  RewardTransactionRecord,
} from "../../src/types/platformMilestones";
import { CentralConfigStore, sharedCentralConfigStore } from "../config/configStore";
import { getUtcQuotaBucket, ServerQuotaService, sharedQuotaService } from "../quota/quotaService";
import type { RewardRepository } from "../storage/repositories";

export interface AdProviderAdapter {
  readonly id: string;
  verifyCompletion(params: {
    session: RewardedAdSession;
    transactionId: string;
    signature: string;
    rawPayload: string;
  }): { valid: boolean; reason?: string };
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b) || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/**
 * HMAC-SHA256 Server-Side Verification adapter.
 * Expected signed message: `${sessionId}:${uid}:${nonce}:${transactionId}`.
 */
export function createHmacSsvAdapter(getSecret: () => string): AdProviderAdapter {
  return {
    id: "ssv_hmac",
    verifyCompletion({ session, transactionId, signature }) {
      const secret = getSecret().trim();
      if (!secret) {
        return { valid: false, reason: "Server reward signing secret is not configured." };
      }
      const message = `${session.sessionId}:${session.uid}:${session.nonce}:${transactionId}`;
      const expected = crypto.createHmac("sha256", secret).update(message).digest("hex");
      if (!timingSafeHexEqual(expected, signature.trim())) {
        return { valid: false, reason: "Invalid server-side verification signature." };
      }
      return { valid: true };
    },
  };
}

/**
 * Policy guard adapter for AdSense.
 * Google AdSense prohibits incentivized/rewarded clicks in WebViews and has no
 * cryptographic rewarded-video SSV callback, so claims are always rejected safely.
 */
export const adSensePolicyBlockedAdapter: AdProviderAdapter = {
  id: "adsense_policy_blocked",
  verifyCompletion() {
    return {
      valid: false,
      reason:
        "AdSense cannot verify rewarded ad completion and prohibits incentivized ads inside WebViews. Use a server-verifiable provider such as AdMob SSV.",
    };
  },
};

/**
 * Default adapter while advertising is disabled for the current development phase.
 */
export const disabledAdAdapter: AdProviderAdapter = {
  id: "disabled",
  verifyCompletion() {
    return {
      valid: false,
      reason: "Advertising is disabled in this development phase. No rewards can be granted.",
    };
  },
};

/**
 * Contract-only placeholder for future Google AdMob SSV (ECDSA) verification.
 * Always rejects claims until a live Google public-key ECDSA verifier is implemented.
 */
export const adMobSsvContractAdapter: AdProviderAdapter = {
  id: "admob_ssv_contract",
  verifyCompletion() {
    return {
      valid: false,
      reason:
        "AdMob SSV verification is preserved as a contract only and is not yet implemented.",
    };
  },
};

export interface VerifyRewardResult {
  ok: boolean;
  statusCode: number;
  transaction?: RewardTransactionRecord;
  bonusBalanceToday?: number;
  error?: string;
}

/**
 * Milestone 4 — Provider-neutral Rewarded Ads Verification Service.
 * Never grants rewards on unverified client claims alone.
 * Enforces nonce-bound sessions, expiry, HMAC/SSV verification, replay protection,
 * cooldowns, and daily reward caps pulled from CentralConfigStore.
 */
export class RewardedAdService {
  private readonly sessions = new Map<string, RewardedAdSession>();
  private readonly usedTransactionIds = new Set<string>();
  private readonly historyByUid = new Map<string, RewardTransactionRecord[]>();
  private readonly lastRewardAtByUid = new Map<string, number>();
  private readonly userLocks = new Map<string, Promise<void>>();
  private readonly configStore: CentralConfigStore;
  private readonly quotaService: ServerQuotaService;
  private readonly rewardRepo?: RewardRepository;
  private readonly customSecretProvider?: () => string;

  private static readonly MAX_ACTIVE_SESSIONS_PER_USER = 3;

  constructor(options?: {
    configStore?: CentralConfigStore;
    quotaService?: ServerQuotaService;
    rewardRepo?: RewardRepository;
    signingSecretProvider?: () => string;
  }) {
    this.configStore = options?.configStore || sharedCentralConfigStore;
    this.quotaService = options?.quotaService || sharedQuotaService;
    this.rewardRepo = options?.rewardRepo;
    this.customSecretProvider = options?.signingSecretProvider;
  }

  private async withUserLock<T>(uid: string, fn: () => T | Promise<T>): Promise<T> {
    const previous = this.userLocks.get(uid) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => current);
    this.userLocks.set(uid, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.userLocks.get(uid) === chained) {
        this.userLocks.delete(uid);
      }
    }
  }

  private pruneExpiredSessions(nowMs: number): void {
    for (const [id, ses] of this.sessions.entries()) {
      if (ses.status === "issued" && Date.parse(ses.expiresAt) < nowMs) {
        ses.status = "expired";
      }
      if (ses.status !== "issued" && Date.parse(ses.expiresAt) + 3600_000 < nowMs) {
        this.sessions.delete(id);
      }
    }
  }

  private getSigningSecret(): string {
    return (
      this.customSecretProvider?.() ??
      process.env.REWARD_SIGNING_SECRET ??
      ""
    ).trim();
  }

  private getAdapter(): AdProviderAdapter {
    const mode = this.configStore.getConfig().ads.providerMode;
    if (mode === "ssv_hmac") {
      return createHmacSsvAdapter(() => this.getSigningSecret());
    }
    if (mode === "admob_ssv_contract") {
      return adMobSsvContractAdapter;
    }
    if (mode === "adsense_policy_blocked") {
      return adSensePolicyBlockedAdapter;
    }
    return disabledAdAdapter;
  }

  private countGrantedToday(uid: string, dateKey: string): number {
    const list = this.historyByUid.get(uid) || [];
    return list.filter((t) => t.status === "granted" && t.dateKey === dateKey).length;
  }

  private recordTransaction(record: RewardTransactionRecord): void {
    const existing = this.historyByUid.get(record.uid) || [];
    existing.unshift(record);
    if (existing.length > 100) existing.length = 100;
    this.historyByUid.set(record.uid, existing);
  }

  issueSession(
    uid: string,
    nowMs = Date.now()
  ): { ok: true; session: RewardedAdSession } | { ok: false; statusCode: number; error: string } {
    this.pruneExpiredSessions(nowMs);
    const cfg = this.configStore.getConfig();
    if (!cfg.featureFlags.rewardedAdsEnabled || !cfg.ads.enabled) {
      return {
        ok: false,
        statusCode: 503,
        error: cfg.ads.policyNotice,
      };
    }
    if (
      cfg.ads.providerMode === "adsense_policy_blocked" ||
      cfg.ads.providerMode === "disabled" ||
      cfg.ads.providerMode === "admob_ssv_contract"
    ) {
      return {
        ok: false,
        statusCode: 503,
        error: cfg.ads.policyNotice,
      };
    }
    if (cfg.ads.providerMode === "ssv_hmac" && !this.getSigningSecret()) {
      return {
        ok: false,
        statusCode: 503,
        error: "Reward verification secret is not configured on the server.",
      };
    }

    const bucket = getUtcQuotaBucket(nowMs);
    if (this.countGrantedToday(uid, bucket.dateKey) >= cfg.ads.maxRewardsPerDay) {
      return {
        ok: false,
        statusCode: 429,
        error: `Daily reward limit reached (${cfg.ads.maxRewardsPerDay}/day). Resets at 00:00 UTC.`,
      };
    }

    const activeForUser = Array.from(this.sessions.values()).filter(
      (s) => s.uid === uid && s.status === "issued" && Date.parse(s.expiresAt) >= nowMs
    );
    if (activeForUser.length >= RewardedAdService.MAX_ACTIVE_SESSIONS_PER_USER) {
      return {
        ok: false,
        statusCode: 429,
        error: "Too many active rewarded ad sessions. Please finish or wait for them to expire.",
      };
    }

    const lastRewardMs = this.lastRewardAtByUid.get(uid) || 0;
    const cooldownMs = cfg.ads.cooldownSeconds * 1000;
    if (cooldownMs > 0 && nowMs - lastRewardMs < cooldownMs) {
      const waitSec = Math.ceil((cooldownMs - (nowMs - lastRewardMs)) / 1000);
      return {
        ok: false,
        statusCode: 429,
        error: `Please wait ${waitSec}s before starting another rewarded ad.`,
      };
    }

    const session: RewardedAdSession = {
      sessionId: `adses_${crypto.randomBytes(10).toString("hex")}`,
      uid,
      nonce: crypto.randomBytes(16).toString("hex"),
      provider: cfg.ads.providerMode,
      rewardAmount: cfg.ads.rewardRequestsPerCompletion,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + cfg.ads.sessionTtlSeconds * 1000).toISOString(),
      status: "issued",
    };
    this.sessions.set(session.sessionId, session);
    return { ok: true, session };
  }

  async issueSessionAsync(
    uid: string,
    nowMs = Date.now()
  ): Promise<{ ok: true; session: RewardedAdSession } | { ok: false; statusCode: number; error: string }> {
    if (!this.rewardRepo) return this.issueSession(uid, nowMs);
    const cfg = this.configStore.getConfig();
    if (!cfg.featureFlags.rewardedAdsEnabled || !cfg.ads.enabled) {
      return { ok: false, statusCode: 503, error: cfg.ads.policyNotice };
    }
    if (
      cfg.ads.providerMode === "adsense_policy_blocked" ||
      cfg.ads.providerMode === "disabled" ||
      cfg.ads.providerMode === "admob_ssv_contract"
    ) {
      return { ok: false, statusCode: 503, error: cfg.ads.policyNotice };
    }
    if (cfg.ads.providerMode === "ssv_hmac" && !this.getSigningSecret()) {
      return {
        ok: false,
        statusCode: 503,
        error: "Reward verification secret is not configured on the server.",
      };
    }

    const bucket = getUtcQuotaBucket(nowMs);
    const [grantedToday, activeCount, lastRewardMs] = await Promise.all([
      this.rewardRepo.countGrantedToday(uid, bucket.dateKey),
      this.rewardRepo.countActiveIssuedSessions(uid, nowMs),
      this.rewardRepo.getLastRewardAtMs(uid),
    ]);
    if (grantedToday >= cfg.ads.maxRewardsPerDay) {
      return {
        ok: false,
        statusCode: 429,
        error: `Daily reward limit reached (${cfg.ads.maxRewardsPerDay}/day). Resets at 00:00 UTC.`,
      };
    }
    if (activeCount >= RewardedAdService.MAX_ACTIVE_SESSIONS_PER_USER) {
      return {
        ok: false,
        statusCode: 429,
        error: "Too many active rewarded ad sessions. Please finish or wait for them to expire.",
      };
    }
    const cooldownMs = cfg.ads.cooldownSeconds * 1000;
    if (cooldownMs > 0 && lastRewardMs > 0 && nowMs - lastRewardMs < cooldownMs) {
      const waitSec = Math.ceil((cooldownMs - (nowMs - lastRewardMs)) / 1000);
      return {
        ok: false,
        statusCode: 429,
        error: `Please wait ${waitSec}s before starting another rewarded ad.`,
      };
    }

    const session: RewardedAdSession = {
      sessionId: `adses_${crypto.randomBytes(10).toString("hex")}`,
      uid,
      nonce: crypto.randomBytes(16).toString("hex"),
      provider: cfg.ads.providerMode,
      rewardAmount: cfg.ads.rewardRequestsPerCompletion,
      createdAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + cfg.ads.sessionTtlSeconds * 1000).toISOString(),
      status: "issued",
    };
    await this.rewardRepo.saveSession(session);
    return { ok: true, session };
  }

  async verifyAndGrantReward(params: {
    uid: string;
    sessionId: string;
    transactionId: string;
    signature: string;
    nowMs?: number;
  }): Promise<VerifyRewardResult> {
    const nowMs = params.nowMs ?? Date.now();
    return this.withUserLock(params.uid, async () => {
      const bucket = getUtcQuotaBucket(nowMs);
      const cleanTxId = (typeof params.transactionId === "string" ? params.transactionId : "").trim();
      const cleanSessionId = (typeof params.sessionId === "string" ? params.sessionId : "").trim();
      const cleanSig = (typeof params.signature === "string" ? params.signature : "").trim();

      if (!/^adses_[0-9a-f]{20}$/.test(cleanSessionId) || !/^[A-Za-z0-9._-]{8,128}$/.test(cleanTxId)) {
        return {
          ok: false,
          statusCode: 400,
          error: "Valid sessionId and transactionId are required.",
        };
      }

      const cfg = this.configStore.getConfig();
      if (
        !cfg.featureFlags.rewardedAdsEnabled ||
        !cfg.ads.enabled ||
        cfg.ads.providerMode === "adsense_policy_blocked" ||
        cfg.ads.providerMode === "disabled" ||
        cfg.ads.providerMode === "admob_ssv_contract"
      ) {
        return {
          ok: false,
          statusCode: 503,
          error: cfg.ads.policyNotice,
        };
      }

      if (this.rewardRepo) {
        const storedSession = await this.rewardRepo.getSession(params.uid, cleanSessionId);
        if (!storedSession || storedSession.uid !== params.uid) {
          return {
            ok: false,
            statusCode: 404,
            error: "Rewarded ad session not found for this account.",
          };
        }
        if (Date.parse(storedSession.expiresAt) < nowMs) {
          return {
            ok: false,
            statusCode: 410,
            error: "Rewarded ad session has expired.",
          };
        }
        const adapter = this.getAdapter();
        const sigCheck = adapter.verifyCompletion({
          session: storedSession,
          transactionId: cleanTxId,
          signature: cleanSig,
          rawPayload: `${storedSession.sessionId}:${storedSession.uid}:${storedSession.nonce}:${cleanTxId}`,
        });
        if (!sigCheck.valid) {
          const badRecord: RewardTransactionRecord = {
            transactionId: cleanTxId,
            uid: params.uid,
            sessionId: storedSession.sessionId,
            provider: storedSession.provider,
            rewardType: "ai_quota_requests",
            rewardAmount: 0,
            status: "rejected_invalid",
            dateKey: bucket.dateKey,
            verifiedAt: new Date(nowMs).toISOString(),
            reason: sigCheck.reason || "Verification failed.",
          };
          await this.rewardRepo.recordTransaction(badRecord, 100);
          return {
            ok: false,
            statusCode: 403,
            transaction: badRecord,
            error: sigCheck.reason || "Reward verification failed.",
          };
        }

        const claimed = await this.rewardRepo.claimVerifiedRewardAtomic({
          uid: params.uid,
          sessionId: cleanSessionId,
          transactionId: cleanTxId,
          dateKey: bucket.dateKey,
          nowMs,
          maxRewardsPerDay: cfg.ads.maxRewardsPerDay,
          cooldownSeconds: cfg.ads.cooldownSeconds,
          maxHistoryPerUser: 100,
          creditDailyQuotaBonus: true,
        });
        if (!claimed.ok) {
          return {
            ok: false,
            statusCode: claimed.statusCode,
            transaction: claimed.duplicateRecord,
            error: claimed.error,
          };
        }

        const bonusBalanceToday =
          typeof claimed.bonusBalanceToday === "number"
            ? claimed.bonusBalanceToday
            : await this.quotaService.grantRewardBonusRequests(
                params.uid,
                claimed.session.rewardAmount,
                nowMs
              );
        return {
          ok: true,
          statusCode: 200,
          transaction: claimed.transaction,
          bonusBalanceToday,
        };
      }

      const session = this.sessions.get(cleanSessionId);
      if (!session || session.uid !== params.uid) {
        return {
          ok: false,
          statusCode: 404,
          error: "Rewarded ad session not found for this account.",
        };
      }

      if (Date.parse(session.expiresAt) < nowMs) {
        session.status = "expired";
        return {
          ok: false,
          statusCode: 410,
          error: "Rewarded ad session has expired.",
        };
      }

      if (session.status !== "issued" || this.usedTransactionIds.has(cleanTxId)) {
        const dupRecord: RewardTransactionRecord = {
          transactionId: cleanTxId,
          uid: params.uid,
          sessionId: session.sessionId,
          provider: session.provider,
          rewardType: "ai_quota_requests",
          rewardAmount: 0,
          status: "rejected_duplicate",
          dateKey: bucket.dateKey,
          verifiedAt: new Date(nowMs).toISOString(),
          reason: "Duplicate or replayed reward transaction rejected.",
        };
        this.recordTransaction(dupRecord);
        return {
          ok: false,
          statusCode: 409,
          transaction: dupRecord,
          error: "This reward transaction has already been claimed.",
        };
      }

      if (this.countGrantedToday(params.uid, bucket.dateKey) >= cfg.ads.maxRewardsPerDay) {
        return {
          ok: false,
          statusCode: 429,
          error: `Daily reward limit reached (${cfg.ads.maxRewardsPerDay}/day).`,
        };
      }

      const lastRewardMs = this.lastRewardAtByUid.get(params.uid) || 0;
      const cooldownMs = cfg.ads.cooldownSeconds * 1000;
      if (cooldownMs > 0 && lastRewardMs > 0 && nowMs - lastRewardMs < cooldownMs) {
        const waitSec = Math.ceil((cooldownMs - (nowMs - lastRewardMs)) / 1000);
        return {
          ok: false,
          statusCode: 429,
          error: `Please wait ${waitSec}s before claiming another reward.`,
        };
      }

      const adapter = this.getAdapter();
      const check = adapter.verifyCompletion({
        session,
        transactionId: cleanTxId,
        signature: cleanSig,
        rawPayload: `${session.sessionId}:${session.uid}:${session.nonce}:${cleanTxId}`,
      });

      if (!check.valid) {
        const badRecord: RewardTransactionRecord = {
          transactionId: cleanTxId,
          uid: params.uid,
          sessionId: session.sessionId,
          provider: session.provider,
          rewardType: "ai_quota_requests",
          rewardAmount: 0,
          status: "rejected_invalid",
          dateKey: bucket.dateKey,
          verifiedAt: new Date(nowMs).toISOString(),
          reason: check.reason || "Verification failed.",
        };
        this.recordTransaction(badRecord);
        return {
          ok: false,
          statusCode: 403,
          transaction: badRecord,
          error: check.reason || "Reward verification failed.",
        };
      }

      // Reserve idempotency state & transaction record before async quota credit;
      // roll back cleanly if crediting throws so a reward is never burned without credit.
      const prevStatus = session.status;
      const prevLastRewardMs = this.lastRewardAtByUid.get(params.uid);
      const prevHistory = (this.historyByUid.get(params.uid) || []).slice();

      session.status = "verified";
      this.usedTransactionIds.add(cleanTxId);
      this.lastRewardAtByUid.set(params.uid, nowMs);

      const granted: RewardTransactionRecord = {
        transactionId: cleanTxId,
        uid: params.uid,
        sessionId: session.sessionId,
        provider: session.provider,
        rewardType: "ai_quota_requests",
        rewardAmount: session.rewardAmount,
        status: "granted",
        dateKey: bucket.dateKey,
        verifiedAt: new Date(nowMs).toISOString(),
      };
      this.recordTransaction(granted);

      let bonusBalanceToday: number;
      try {
        bonusBalanceToday = await this.quotaService.grantRewardBonusRequests(
          params.uid,
          session.rewardAmount,
          nowMs
        );
      } catch {
        session.status = prevStatus;
        this.usedTransactionIds.delete(cleanTxId);
        if (prevLastRewardMs === undefined) {
          this.lastRewardAtByUid.delete(params.uid);
        } else {
          this.lastRewardAtByUid.set(params.uid, prevLastRewardMs);
        }
        this.historyByUid.set(params.uid, prevHistory);
        return {
          ok: false,
          statusCode: 500,
          error: "Unable to credit bonus quota right now. Please retry.",
        };
      }

      return {
        ok: true,
        statusCode: 200,
        transaction: granted,
        bonusBalanceToday,
      };
    });
  }

  getHistory(uid: string, limit = 50): RewardTransactionRecord[] {
    const list = this.historyByUid.get(uid) || [];
    return list.slice(0, Math.max(1, Math.min(100, Math.floor(limit)))).map((r) => ({ ...r }));
  }

  async getHistoryAsync(uid: string, limit = 50): Promise<RewardTransactionRecord[]> {
    if (this.rewardRepo) return this.rewardRepo.getHistory(uid, limit);
    return this.getHistory(uid, limit);
  }

  getStatusForUser(uid: string, nowMs = Date.now()) {
    const cfg = this.configStore.getConfig();
    const bucket = getUtcQuotaBucket(nowMs);
    const grantedToday = this.countGrantedToday(uid, bucket.dateKey);
    return {
      enabled: cfg.featureFlags.rewardedAdsEnabled && cfg.ads.enabled,
      providerMode: cfg.ads.providerMode,
      rewardRequestsPerCompletion: cfg.ads.rewardRequestsPerCompletion,
      maxRewardsPerDay: cfg.ads.maxRewardsPerDay,
      grantedToday,
      remainingToday: Math.max(0, cfg.ads.maxRewardsPerDay - grantedToday),
      cooldownSeconds: cfg.ads.cooldownSeconds,
      policyNotice: cfg.ads.policyNotice,
    };
  }

  async getStatusForUserAsync(uid: string, nowMs = Date.now()) {
    if (!this.rewardRepo) return this.getStatusForUser(uid, nowMs);
    const cfg = this.configStore.getConfig();
    const bucket = getUtcQuotaBucket(nowMs);
    const grantedToday = await this.rewardRepo.countGrantedToday(uid, bucket.dateKey);
    return {
      enabled: cfg.featureFlags.rewardedAdsEnabled && cfg.ads.enabled,
      providerMode: cfg.ads.providerMode,
      rewardRequestsPerCompletion: cfg.ads.rewardRequestsPerCompletion,
      maxRewardsPerDay: cfg.ads.maxRewardsPerDay,
      grantedToday,
      remainingToday: Math.max(0, cfg.ads.maxRewardsPerDay - grantedToday),
      cooldownSeconds: cfg.ads.cooldownSeconds,
      policyNotice: cfg.ads.policyNotice,
    };
  }

  resetForTests(): void {
    this.sessions.clear();
    this.usedTransactionIds.clear();
    this.historyByUid.clear();
    this.lastRewardAtByUid.clear();
  }
}

export const sharedRewardedAdService = new RewardedAdService();
