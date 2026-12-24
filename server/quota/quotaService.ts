import crypto from "node:crypto";
import type {
  QuotaBucketKey,
  QuotaExceededPayload,
  QuotaReservation,
  UsageLedgerEntry,
  UserQuotaStatus,
} from "../../src/types/platformMilestones";
import { CentralConfigStore, sharedCentralConfigStore } from "../config/configStore";
import type { QuotaRepository } from "../storage/repositories";

/**
 * Computes consistent UTC daily and monthly quota bucket keys and ISO reset times.
 */
export function getUtcQuotaBucket(nowMs = Date.now()): QuotaBucketKey {
  const d = new Date(nowMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const date = d.getUTCDate();

  const dateKey = `${year}-${String(month + 1).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
  const monthKey = `${year}-${String(month + 1).padStart(2, "0")}`;

  const dailyResetAt = new Date(Date.UTC(year, month, date + 1, 0, 0, 0, 0)).toISOString();
  const monthlyResetAt = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0)).toISOString();

  return { dateKey, monthKey, dailyResetAt, monthlyResetAt };
}

interface UserCounters {
  dateKey: string;
  monthKey: string;
  dailyUsed: number;
  dailyRewardBonus: number;
  monthlyUsed: number;
  tokensUsedToday: number;
  tokensUsedThisMonth: number;
  byProviderToday: Record<string, number>;
  byModelToday: Record<string, number>;
  minuteTimestamps: number[];
  activeReservations: Map<string, QuotaReservation>;
  history: UsageLedgerEntry[];
}

export interface ReserveQuotaParams {
  uid: string;
  tier: "user" | "admin";
  providerId: string;
  modelId: string;
  requestId: string;
  nowMs?: number;
}

export type ReserveQuotaResult =
  | { ok: true; reservation: QuotaReservation; status: UserQuotaStatus }
  | { ok: false; statusCode: 429; payload: QuotaExceededPayload };

const MAX_HISTORY_PER_USER = 200;

/**
 * Server-authoritative AI Quota & Usage Service (Milestone 3).
 *
 * Security & Integrity Guarantees:
 * - Never trusts client-provided counters.
 * - Serializes per-user state mutations with an async mutex to prevent concurrent race bypasses.
 * - Two-phase lifecycle: reserveQuota() -> commitQuota() on success OR releaseQuota() on error.
 *   Failed upstream provider requests release the reserved slot so user quota stays accurate.
 * - Enforces UTC daily/monthly reset policy, sliding-window RPM rate limit, model availability,
 *   and provider/model soft caps driven by CentralConfigStore (Milestone 2).
 */
export class ServerQuotaService {
  private readonly users = new Map<string, UserCounters>();
  private readonly userLocks = new Map<string, Promise<void>>();
  private readonly configStore: CentralConfigStore;
  private readonly quotaRepo?: QuotaRepository;

  constructor(
    configStore: CentralConfigStore = sharedCentralConfigStore,
    quotaRepo?: QuotaRepository
  ) {
    this.configStore = configStore;
    this.quotaRepo = quotaRepo;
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

  private getOrRolloverUser(uid: string, nowMs: number): UserCounters {
    const bucket = getUtcQuotaBucket(nowMs);
    let record = this.users.get(uid);
    if (!record) {
      record = {
        dateKey: bucket.dateKey,
        monthKey: bucket.monthKey,
        dailyUsed: 0,
        dailyRewardBonus: 0,
        monthlyUsed: 0,
        tokensUsedToday: 0,
        tokensUsedThisMonth: 0,
        byProviderToday: {},
        byModelToday: {},
        minuteTimestamps: [],
        activeReservations: new Map(),
        history: [],
      };
      this.users.set(uid, record);
      return record;
    }

    if (record.dateKey !== bucket.dateKey) {
      record.dateKey = bucket.dateKey;
      record.dailyUsed = 0;
      record.dailyRewardBonus = 0;
      record.tokensUsedToday = 0;
      record.byProviderToday = {};
      record.byModelToday = {};
    }
    if (record.monthKey !== bucket.monthKey) {
      record.monthKey = bucket.monthKey;
      record.monthlyUsed = 0;
      record.tokensUsedThisMonth = 0;
    }

    // Expire stale orphaned reservations older than 5 minutes so slots never leak.
    for (const [id, res] of record.activeReservations.entries()) {
      if (nowMs - res.reservedAtMs > 5 * 60_000) {
        record.activeReservations.delete(id);
      }
    }

    return record;
  }

  private buildStatusSnapshot(
    uid: string,
    tier: "user" | "admin",
    record: UserCounters,
    nowMs: number
  ): UserQuotaStatus {
    const cfg = this.configStore.getConfig();
    const tierLimits = tier === "admin" ? cfg.quotas.admin : cfg.quotas.user;
    const bucket = getUtcQuotaBucket(nowMs);
    const activeCount = record.activeReservations.size;
    const effectiveDailyLimit = tierLimits.dailyRequests + record.dailyRewardBonus;
    const monthlyLimit = tierLimits.monthlyRequests ?? 10_000;

    return {
      uid,
      tier,
      timezone: "UTC",
      dateKey: bucket.dateKey,
      monthKey: bucket.monthKey,
      dailyResetAt: bucket.dailyResetAt,
      monthlyResetAt: bucket.monthlyResetAt,
      dailyUsed: record.dailyUsed,
      dailyBaseLimit: tierLimits.dailyRequests,
      dailyRewardBonus: record.dailyRewardBonus,
      dailyEffectiveLimit: effectiveDailyLimit,
      dailyRemaining: Math.max(0, effectiveDailyLimit - (record.dailyUsed + activeCount)),
      monthlyUsed: record.monthlyUsed,
      monthlyLimit,
      monthlyRemaining: Math.max(0, monthlyLimit - (record.monthlyUsed + activeCount)),
      tokensUsedToday: record.tokensUsedToday,
      tokensUsedThisMonth: record.tokensUsedThisMonth,
      activeReservations: activeCount,
      byProviderToday: { ...record.byProviderToday },
      byModelToday: { ...record.byModelToday },
    };
  }

  async getStatus(
    uid: string,
    tier: "user" | "admin",
    nowMs = Date.now()
  ): Promise<UserQuotaStatus> {
    if (this.quotaRepo) {
      const cfg = this.configStore.getConfig();
      const bucket = getUtcQuotaBucket(nowMs);
      return this.quotaRepo.getStatus({
        uid,
        tier,
        nowMs,
        ...bucket,
        tierLimits: tier === "admin" ? cfg.quotas.admin : cfg.quotas.user,
      });
    }
    return this.withUserLock(uid, () => {
      const existing = this.users.get(uid);
      if (!existing) {
        const bucket = getUtcQuotaBucket(nowMs);
        const empty: UserCounters = {
          dateKey: bucket.dateKey,
          monthKey: bucket.monthKey,
          dailyUsed: 0,
          dailyRewardBonus: 0,
          monthlyUsed: 0,
          tokensUsedToday: 0,
          tokensUsedThisMonth: 0,
          byProviderToday: {},
          byModelToday: {},
          minuteTimestamps: [],
          activeReservations: new Map(),
          history: [],
        };
        return this.buildStatusSnapshot(uid, tier, empty, nowMs);
      }
      const record = this.getOrRolloverUser(uid, nowMs);
      return this.buildStatusSnapshot(uid, tier, record, nowMs);
    });
  }

  async getHistory(uid: string, limit = 50): Promise<UsageLedgerEntry[]> {
    if (this.quotaRepo) {
      return this.quotaRepo.getHistory(uid, limit);
    }
    return this.withUserLock(uid, () => {
      const record = this.users.get(uid);
      if (!record) return [];
      const capped = Math.max(1, Math.min(MAX_HISTORY_PER_USER, Math.floor(limit)));
      return record.history.slice(0, capped).map((e) => ({ ...e }));
    });
  }

  async reserveQuota(params: ReserveQuotaParams): Promise<ReserveQuotaResult> {
    const nowMs = params.nowMs ?? Date.now();
    if (this.quotaRepo) {
      const cfg = this.configStore.getConfig();
      const tierLimits = params.tier === "admin" ? cfg.quotas.admin : cfg.quotas.user;
      const bucket = getUtcQuotaBucket(nowMs);
      const providerKey = params.providerId.trim().toLowerCase();
      const modelKey = params.modelId.trim().toLowerCase();
      const modelPolicy = cfg.models.availability.find(
        (m) =>
          m.modelId.toLowerCase() === modelKey &&
          m.providerId.toLowerCase() === providerKey
      );
      return this.quotaRepo.reserveQuotaAtomic({
        uid: params.uid,
        tier: params.tier,
        providerId: providerKey,
        modelId: modelKey,
        requestId: params.requestId,
        nowMs,
        ...bucket,
        tierLimits,
        providerPolicy: cfg.providers.limits[providerKey],
        modelDailySoftCap: modelPolicy?.dailySoftCap,
      });
    }
    return this.withUserLock(params.uid, () => {
      const cfg = this.configStore.getConfig();
      const tierLimits = params.tier === "admin" ? cfg.quotas.admin : cfg.quotas.user;
      const bucket = getUtcQuotaBucket(nowMs);
      const record = this.getOrRolloverUser(params.uid, nowMs);

      // 1. Sliding-window per-minute rate limit
      const windowStart = nowMs - 60_000;
      record.minuteTimestamps = record.minuteTimestamps.filter((ts) => ts > windowStart);
      const rpmLimit = tierLimits.requestsPerMinute ?? 60;
      if (record.minuteTimestamps.length >= rpmLimit) {
        const oldest = record.minuteTimestamps[0];
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - nowMs) / 1000));
        return {
          ok: false,
          statusCode: 429,
          payload: {
            error: "Rate limit exceeded. Please wait briefly before retrying.",
            code: "rate_limited",
            errorType: "quota",
            scope: "minute",
            resetAt: new Date(nowMs + retryAfterSeconds * 1000).toISOString(),
            retryAfterSeconds,
            remaining: 0,
            limit: rpmLimit,
            requestId: params.requestId,
          },
        };
      }

      const activeCount = record.activeReservations.size;
      const effectiveDailyLimit = tierLimits.dailyRequests + record.dailyRewardBonus;
      const monthlyLimit = tierLimits.monthlyRequests ?? 10_000;

      // 2. Daily UTC limit (including verified reward credits)
      if (record.dailyUsed + activeCount >= effectiveDailyLimit) {
        return {
          ok: false,
          statusCode: 429,
          payload: {
            error: "Daily AI request quota exceeded. Quota resets at 00:00 UTC.",
            code: "quota_exceeded",
            errorType: "quota",
            scope: "daily",
            resetAt: bucket.dailyResetAt,
            remaining: 0,
            limit: effectiveDailyLimit,
            requestId: params.requestId,
          },
        };
      }

      // 3. Monthly UTC limit
      if (record.monthlyUsed + activeCount >= monthlyLimit) {
        return {
          ok: false,
          statusCode: 429,
          payload: {
            error: "Monthly AI request quota exceeded.",
            code: "quota_exceeded",
            errorType: "quota",
            scope: "monthly",
            resetAt: bucket.monthlyResetAt,
            remaining: 0,
            limit: monthlyLimit,
            requestId: params.requestId,
          },
        };
      }

      // 4. Provider-specific daily soft cap (for non-admin users)
      const providerKey = params.providerId.trim().toLowerCase();
      const providerPolicy = cfg.providers.limits[providerKey];
      if (params.tier !== "admin" && providerPolicy) {
        const usedForProvider = record.byProviderToday[providerKey] || 0;
        const activeForProvider = Array.from(record.activeReservations.values()).filter(
          (r) => r.providerId === providerKey
        ).length;
        if (usedForProvider + activeForProvider >= providerPolicy.dailyRequestsSoftCap) {
          return {
            ok: false,
            statusCode: 429,
            payload: {
              error: `Daily quota reached for provider "${providerKey}".`,
              code: "provider_quota_exceeded",
              errorType: "quota",
              scope: "provider",
              resetAt: bucket.dailyResetAt,
              remaining: 0,
              limit: providerPolicy.dailyRequestsSoftCap,
              requestId: params.requestId,
            },
          };
        }
      }

      // 5. Model-specific daily soft cap (composite provider:model key avoids cross-provider collisions)
      const modelKey = params.modelId.trim().toLowerCase();
      const compositeModelKey = `${providerKey}:${modelKey}`;
      const modelPolicy = cfg.models.availability.find(
        (m) =>
          m.modelId.toLowerCase() === modelKey &&
          m.providerId.toLowerCase() === providerKey
      );
      if (params.tier !== "admin" && modelPolicy?.dailySoftCap !== undefined) {
        const usedForModel = record.byModelToday[compositeModelKey] || 0;
        const activeForModel = Array.from(record.activeReservations.values()).filter(
          (r) => r.providerId === providerKey && r.modelId === modelKey
        ).length;
        if (usedForModel + activeForModel >= modelPolicy.dailySoftCap) {
          return {
            ok: false,
            statusCode: 429,
            payload: {
              error: `Daily quota reached for model "${params.modelId}".`,
              code: "model_quota_exceeded",
              errorType: "quota",
              scope: "model",
              resetAt: bucket.dailyResetAt,
              remaining: 0,
              limit: modelPolicy.dailySoftCap,
              requestId: params.requestId,
            },
          };
        }
      }

      const reservation: QuotaReservation = {
        reservationId: `res_${crypto.randomBytes(8).toString("hex")}`,
        uid: params.uid,
        requestId: params.requestId,
        providerId: providerKey,
        modelId: modelKey,
        dateKey: bucket.dateKey,
        monthKey: bucket.monthKey,
        reservedAtMs: nowMs,
        status: "active",
        consumedBonus: record.dailyUsed + activeCount >= tierLimits.dailyRequests,
      };

      record.minuteTimestamps.push(nowMs);
      record.activeReservations.set(reservation.reservationId, reservation);

      return {
        ok: true,
        reservation,
        status: this.buildStatusSnapshot(params.uid, params.tier, record, nowMs),
      };
    });
  }

  async commitQuota(params: {
    uid: string;
    reservationId: string;
    promptTokens?: number;
    completionTokens?: number;
    inputChars?: number;
    outputChars?: number;
    nowMs?: number;
  }): Promise<boolean> {
    const nowMs = params.nowMs ?? Date.now();
    if (this.quotaRepo) {
      const bucket = getUtcQuotaBucket(nowMs);
      return this.quotaRepo.commitQuotaAtomic({
        uid: params.uid,
        reservationId: params.reservationId,
        promptTokens: params.promptTokens ?? 0,
        completionTokens: params.completionTokens ?? 0,
        inputChars: params.inputChars ?? 0,
        outputChars: params.outputChars ?? 0,
        nowMs,
        dateKey: bucket.dateKey,
        monthKey: bucket.monthKey,
        maxHistoryPerUser: MAX_HISTORY_PER_USER,
      });
    }
    return this.withUserLock(params.uid, () => {
      const record = this.getOrRolloverUser(params.uid, nowMs);
      const res = record.activeReservations.get(params.reservationId);
      if (!res || res.status !== "active") {
        return false;
      }

      res.status = "committed";
      record.activeReservations.delete(params.reservationId);

      const promptTokens = Math.max(0, Math.floor(params.promptTokens ?? 0));
      const completionTokens = Math.max(0, Math.floor(params.completionTokens ?? 0));
      const totalTokens = promptTokens + completionTokens;
      const compositeModelKey = `${res.providerId}:${res.modelId}`;

      // Only attribute usage to current day/month if reservation started in the same UTC bucket.
      if (res.dateKey === record.dateKey) {
        record.dailyUsed += 1;
        record.tokensUsedToday += totalTokens;
        record.byProviderToday[res.providerId] =
          (record.byProviderToday[res.providerId] || 0) + 1;
        record.byModelToday[compositeModelKey] =
          (record.byModelToday[compositeModelKey] || 0) + 1;
      }
      if (res.monthKey === record.monthKey) {
        record.monthlyUsed += 1;
        record.tokensUsedThisMonth += totalTokens;
      }

      record.history.unshift({
        id: `led_${crypto.randomBytes(6).toString("hex")}`,
        uid: params.uid,
        requestId: res.requestId,
        providerId: res.providerId,
        modelId: res.modelId,
        status: "committed",
        promptTokens,
        completionTokens,
        totalTokens,
        inputChars: Math.max(0, Math.floor(params.inputChars ?? 0)),
        outputChars: Math.max(0, Math.floor(params.outputChars ?? 0)),
        createdAt: new Date(nowMs).toISOString(),
      });
      if (record.history.length > MAX_HISTORY_PER_USER) {
        record.history.length = MAX_HISTORY_PER_USER;
      }
      return true;
    });
  }

  /**
   * Releases a reserved slot when an upstream AI provider fails or the request aborts.
   * Ensures failed requests NEVER consume or corrupt user quota counters.
   */
  async releaseQuota(params: {
    uid: string;
    reservationId: string;
    errorCode?: string;
    nowMs?: number;
  }): Promise<boolean> {
    const nowMs = params.nowMs ?? Date.now();
    if (this.quotaRepo) {
      return this.quotaRepo.releaseQuotaAtomic({
        uid: params.uid,
        reservationId: params.reservationId,
        errorCode: params.errorCode,
        nowMs,
        maxHistoryPerUser: MAX_HISTORY_PER_USER,
      });
    }
    return this.withUserLock(params.uid, () => {
      const record = this.getOrRolloverUser(params.uid, nowMs);
      const res = record.activeReservations.get(params.reservationId);
      if (!res || res.status !== "active") {
        return false;
      }
      res.status = "released";
      record.activeReservations.delete(params.reservationId);

      record.history.unshift({
        id: `led_${crypto.randomBytes(6).toString("hex")}`,
        uid: params.uid,
        requestId: res.requestId,
        providerId: res.providerId,
        modelId: res.modelId,
        status: params.errorCode ? "failed_upstream" : "released",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        inputChars: 0,
        outputChars: 0,
        createdAt: new Date(nowMs).toISOString(),
        ...(params.errorCode ? { errorCode: params.errorCode } : {}),
      });
      if (record.history.length > MAX_HISTORY_PER_USER) {
        record.history.length = MAX_HISTORY_PER_USER;
      }
      return true;
    });
  }

  /**
   * Credits verified reward bonus requests directly into the user's UTC daily bucket.
   * Only callable server-side from verified reward verification flow (Milestone 4).
   */
  async grantRewardBonusRequests(
    uid: string,
    amount: number,
    nowMs = Date.now()
  ): Promise<number> {
    const safeAmount = Math.max(0, Math.min(100, Math.floor(amount)));
    if (safeAmount <= 0) return 0;
    if (this.quotaRepo) {
      const bucket = getUtcQuotaBucket(nowMs);
      return this.quotaRepo.grantRewardBonusAtomic({
        uid,
        amount: safeAmount,
        dateKey: bucket.dateKey,
        monthKey: bucket.monthKey,
        nowMs,
      });
    }
    return this.withUserLock(uid, () => {
      const record = this.getOrRolloverUser(uid, nowMs);
      record.dailyRewardBonus += safeAmount;
      return record.dailyRewardBonus;
    });
  }

  resetForTests(): void {
    this.users.clear();
    this.userLocks.clear();
  }
}

export const sharedQuotaService = new ServerQuotaService(sharedCentralConfigStore);
