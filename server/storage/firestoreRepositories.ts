import crypto from "node:crypto";
import type {
  CentralPlatformConfigV2,
  NotificationHistoryItem,
  QuotaReservation,
  RegisteredDeviceToken,
  RewardedAdSession,
  RewardTransactionRecord,
  StoredUploadMetadata,
  UsageLedgerEntry,
  UserNotificationPreferences,
  UserQuotaStatus,
  UserUploadStorageSummary,
} from "../../src/types/platformMilestones";
import type {
  ConfigRepository,
  FirestoreClientLike,
  NotificationRepository,
  QuotaRepository,
  QuotaReserveInput,
  QuotaReserveRepoResult,
  RewardRepository,
  UploadRepository,
} from "./repositories";

function assertSafeDocId(raw: string, label: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed || trimmed.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    throw new Error(`Invalid ${label} identifier.`);
  }
  return trimmed;
}

function safeFirestoreSegment(raw: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed || trimmed.length > 128 || trimmed.includes("/") || trimmed === "." || trimmed === "..") {
    throw new Error("Invalid Firestore path segment.");
  }
  return trimmed;
}

/**
 * Strips `undefined` values before writing to Firestore (Firestore rejects undefined).
 */
function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      out[k] = stripUndefined(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function compositeKeyForMap(providerId: string, modelId: string): string {
  // Firestore field paths reject dots unless escaped; use underscore-safe encoding in stored maps
  // and decode when returning to callers.
  return `${providerId}__${modelId}`.replace(/[^A-Za-z0-9:_-]/g, "_");
}

// ---------------------------------------------------------------------------
// Milestone 2 — Firestore Central Config Repository (`platform_config/v2`)
// ---------------------------------------------------------------------------

export class FirestoreConfigRepository implements ConfigRepository {
  private readonly db: FirestoreClientLike;
  private readonly docPath: string;

  constructor(db: FirestoreClientLike, docPath = "platform_config/v2") {
    this.db = db;
    this.docPath = docPath;
  }

  async load(): Promise<CentralPlatformConfigV2 | null> {
    const snap = await this.db.doc(this.docPath).get();
    if (!snap.exists) return null;
    const data = snap.data();
    if (!data || data.schemaVersion !== 2) return null;
    return structuredClone(data as unknown as CentralPlatformConfigV2);
  }

  async save(config: CentralPlatformConfigV2): Promise<void> {
    const ref = this.db.doc(this.docPath);
    await this.db.runTransaction(async (tx) => {
      await tx.get(ref);
      tx.set(ref, stripUndefined(config as unknown as Record<string, unknown>));
    });
  }
}

// ---------------------------------------------------------------------------
// Milestone 3 — Firestore Quota Repository
//   users/{uid}/quota_daily/{dateKey}
//   users/{uid}/quota_monthly/{monthKey}
//   users/{uid}/quota_rate/sliding_window
//   users/{uid}/quota_reservations/{reservationId}
//   users/{uid}/usage_ledger/{entryId}
// ---------------------------------------------------------------------------

interface DailyBucketDoc {
  uid: string;
  dateKey: string;
  dailyUsed: number;
  dailyRewardBonus: number;
  activeCount: number;
  tokensUsedToday: number;
  byProviderToday: Record<string, number>;
  byModelToday: Record<string, number>;
  activeByProvider: Record<string, number>;
  activeByModel: Record<string, number>;
  updatedAtMs: number;
}

interface MonthlyBucketDoc {
  uid: string;
  monthKey: string;
  monthlyUsed: number;
  activeCount: number;
  tokensUsedThisMonth: number;
  updatedAtMs: number;
}

function emptyDailyDoc(uid: string, dateKey: string, nowMs: number): DailyBucketDoc {
  return {
    uid,
    dateKey,
    dailyUsed: 0,
    dailyRewardBonus: 0,
    activeCount: 0,
    tokensUsedToday: 0,
    byProviderToday: {},
    byModelToday: {},
    activeByProvider: {},
    activeByModel: {},
    updatedAtMs: nowMs,
  };
}

function emptyMonthlyDoc(uid: string, monthKey: string, nowMs: number): MonthlyBucketDoc {
  return {
    uid,
    monthKey,
    monthlyUsed: 0,
    activeCount: 0,
    tokensUsedThisMonth: 0,
    updatedAtMs: nowMs,
  };
}

function normalizeModelKeys(raw: Record<string, unknown> | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[k] = Math.floor(v);
    }
  }
  return out;
}

function coerceDailyDoc(
  data: Record<string, unknown> | undefined,
  uid: string,
  dateKey: string,
  nowMs: number
): DailyBucketDoc {
  if (!data || data.dateKey !== dateKey) return emptyDailyDoc(uid, dateKey, nowMs);
  return {
    uid,
    dateKey,
    dailyUsed: Math.max(0, Number(data.dailyUsed || 0)),
    dailyRewardBonus: Math.max(0, Number(data.dailyRewardBonus || 0)),
    activeCount: Math.max(0, Number(data.activeCount || 0)),
    tokensUsedToday: Math.max(0, Number(data.tokensUsedToday || 0)),
    byProviderToday: normalizeModelKeys(data.byProviderToday as Record<string, unknown>),
    byModelToday: normalizeModelKeys(data.byModelToday as Record<string, unknown>),
    activeByProvider: normalizeModelKeys(data.activeByProvider as Record<string, unknown>),
    activeByModel: normalizeModelKeys(data.activeByModel as Record<string, unknown>),
    updatedAtMs: Number(data.updatedAtMs || nowMs),
  };
}

function coerceMonthlyDoc(
  data: Record<string, unknown> | undefined,
  uid: string,
  monthKey: string,
  nowMs: number
): MonthlyBucketDoc {
  if (!data || data.monthKey !== monthKey) return emptyMonthlyDoc(uid, monthKey, nowMs);
  return {
    uid,
    monthKey,
    monthlyUsed: Math.max(0, Number(data.monthlyUsed || 0)),
    activeCount: Math.max(0, Number(data.activeCount || 0)),
    tokensUsedThisMonth: Math.max(0, Number(data.tokensUsedThisMonth || 0)),
    updatedAtMs: Number(data.updatedAtMs || nowMs),
  };
}

export class FirestoreQuotaRepository implements QuotaRepository {
  private readonly db: FirestoreClientLike;

  constructor(db: FirestoreClientLike) {
    this.db = db;
  }

  private dailyRef(uid: string, dateKey: string) {
    return this.db.doc(`users/${safeFirestoreSegment(uid)}/quota_daily/${assertSafeDocId(dateKey, "dateKey")}`);
  }

  private monthlyRef(uid: string, monthKey: string) {
    return this.db.doc(`users/${safeFirestoreSegment(uid)}/quota_monthly/${assertSafeDocId(monthKey, "monthKey")}`);
  }

  private rateRef(uid: string) {
    return this.db.doc(`users/${safeFirestoreSegment(uid)}/quota_rate/sliding_window`);
  }

  private reservationRef(uid: string, reservationId: string) {
    return this.db.doc(
      `users/${safeFirestoreSegment(uid)}/quota_reservations/${assertSafeDocId(reservationId, "reservationId")}`
    );
  }

  private ledgerCollection(uid: string) {
    return this.db.collection(`users/${safeFirestoreSegment(uid)}/usage_ledger`);
  }

  private toStatus(params: {
    uid: string;
    tier: "user" | "admin";
    dateKey: string;
    monthKey: string;
    dailyResetAt: string;
    monthlyResetAt: string;
    tierLimits: { dailyRequests: number; monthlyRequests?: number };
    daily: DailyBucketDoc;
    monthly: MonthlyBucketDoc;
  }): UserQuotaStatus {
    const effectiveDailyLimit = params.tierLimits.dailyRequests + params.daily.dailyRewardBonus;
    const monthlyLimit = params.tierLimits.monthlyRequests ?? 10_000;
    return {
      uid: params.uid,
      tier: params.tier,
      timezone: "UTC",
      dateKey: params.dateKey,
      monthKey: params.monthKey,
      dailyResetAt: params.dailyResetAt,
      monthlyResetAt: params.monthlyResetAt,
      dailyUsed: params.daily.dailyUsed,
      dailyBaseLimit: params.tierLimits.dailyRequests,
      dailyRewardBonus: params.daily.dailyRewardBonus,
      dailyEffectiveLimit: effectiveDailyLimit,
      dailyRemaining: Math.max(
        0,
        effectiveDailyLimit - (params.daily.dailyUsed + params.daily.activeCount)
      ),
      monthlyUsed: params.monthly.monthlyUsed,
      monthlyLimit,
      monthlyRemaining: Math.max(
        0,
        monthlyLimit - (params.monthly.monthlyUsed + params.monthly.activeCount)
      ),
      tokensUsedToday: params.daily.tokensUsedToday,
      tokensUsedThisMonth: params.monthly.tokensUsedThisMonth,
      activeReservations: params.daily.activeCount,
      byProviderToday: { ...params.daily.byProviderToday },
      byModelToday: { ...params.daily.byModelToday },
    };
  }

  async getStatus(params: {
    uid: string;
    tier: "user" | "admin";
    nowMs: number;
    dateKey: string;
    monthKey: string;
    dailyResetAt: string;
    monthlyResetAt: string;
    tierLimits: { dailyRequests: number; monthlyRequests?: number };
  }): Promise<UserQuotaStatus> {
    const [dailySnap, monthlySnap] = await Promise.all([
      this.dailyRef(params.uid, params.dateKey).get(),
      this.monthlyRef(params.uid, params.monthKey).get(),
    ]);
    const daily = coerceDailyDoc(
      dailySnap.exists ? dailySnap.data() : undefined,
      params.uid,
      params.dateKey,
      params.nowMs
    );
    const monthly = coerceMonthlyDoc(
      monthlySnap.exists ? monthlySnap.data() : undefined,
      params.uid,
      params.monthKey,
      params.nowMs
    );
    return this.toStatus({ ...params, daily, monthly });
  }

  async getHistory(uid: string, limit: number): Promise<UsageLedgerEntry[]> {
    const capped = Math.max(1, Math.min(200, Math.floor(limit)));
    const snap = await this.ledgerCollection(uid)
      .orderBy("createdAtMs", "desc")
      .limit(capped)
      .get();
    return snap.docs
      .map((d) => d.data() as unknown as UsageLedgerEntry & { createdAtMs?: number })
      .filter((e) => e && e.uid === uid)
      .map(({ createdAtMs: _ignored, ...rest }) => rest as UsageLedgerEntry);
  }

  async reserveQuotaAtomic(input: QuotaReserveInput): Promise<QuotaReserveRepoResult> {
    const providerKey = input.providerId.trim().toLowerCase();
    const modelKey = input.modelId.trim().toLowerCase();
    const rawComposite = `${providerKey}:${modelKey}`;
    const storedModelKey = compositeKeyForMap(providerKey, modelKey);

    const dRef = this.dailyRef(input.uid, input.dateKey);
    const mRef = this.monthlyRef(input.uid, input.monthKey);
    const rRef = this.rateRef(input.uid);

    return this.db.runTransaction(async (tx) => {
      const [dailySnap, monthlySnap, rateSnap] = await Promise.all([
        tx.get(dRef),
        tx.get(mRef),
        tx.get(rRef),
      ]);

      const daily = coerceDailyDoc(
        dailySnap.exists ? dailySnap.data() : undefined,
        input.uid,
        input.dateKey,
        input.nowMs
      );
      const monthly = coerceMonthlyDoc(
        monthlySnap.exists ? monthlySnap.data() : undefined,
        input.uid,
        input.monthKey,
        input.nowMs
      );

      // 1. Sliding-window RPM rate limit
      const windowStart = input.nowMs - 60_000;
      const existingHits = Array.isArray(rateSnap.data()?.timestamps)
        ? (rateSnap.data()!.timestamps as unknown[])
            .filter((t): t is number => typeof t === "number" && Number.isFinite(t) && t > windowStart)
            .slice(-600)
        : [];
      const rpmLimit = input.tierLimits.requestsPerMinute ?? 60;
      if (existingHits.length >= rpmLimit) {
        const oldest = existingHits[0];
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - input.nowMs) / 1000));
        return {
          ok: false,
          statusCode: 429,
          payload: {
            error: "Rate limit exceeded. Please wait briefly before retrying.",
            code: "rate_limited",
            errorType: "quota",
            scope: "minute",
            resetAt: new Date(input.nowMs + retryAfterSeconds * 1000).toISOString(),
            retryAfterSeconds,
            remaining: 0,
            limit: rpmLimit,
            requestId: input.requestId,
          },
        };
      }

      const effectiveDailyLimit = input.tierLimits.dailyRequests + daily.dailyRewardBonus;
      const monthlyLimit = input.tierLimits.monthlyRequests ?? 10_000;

      // 2. Daily UTC limit
      if (daily.dailyUsed + daily.activeCount >= effectiveDailyLimit) {
        return {
          ok: false,
          statusCode: 429,
          payload: {
            error: "Daily AI request quota exceeded. Quota resets at 00:00 UTC.",
            code: "quota_exceeded",
            errorType: "quota",
            scope: "daily",
            resetAt: input.dailyResetAt,
            remaining: 0,
            limit: effectiveDailyLimit,
            requestId: input.requestId,
          },
        };
      }

      // 3. Monthly UTC limit
      if (monthly.monthlyUsed + monthly.activeCount >= monthlyLimit) {
        return {
          ok: false,
          statusCode: 429,
          payload: {
            error: "Monthly AI request quota exceeded.",
            code: "quota_exceeded",
            errorType: "quota",
            scope: "monthly",
            resetAt: input.monthlyResetAt,
            remaining: 0,
            limit: monthlyLimit,
            requestId: input.requestId,
          },
        };
      }

      // 4. Provider soft cap
      if (input.tier !== "admin" && input.providerPolicy) {
        const usedP = daily.byProviderToday[providerKey] || 0;
        const activeP = daily.activeByProvider[providerKey] || 0;
        if (usedP + activeP >= input.providerPolicy.dailyRequestsSoftCap) {
          return {
            ok: false,
            statusCode: 429,
            payload: {
              error: `Daily quota reached for provider "${providerKey}".`,
              code: "provider_quota_exceeded",
              errorType: "quota",
              scope: "provider",
              resetAt: input.dailyResetAt,
              remaining: 0,
              limit: input.providerPolicy.dailyRequestsSoftCap,
              requestId: input.requestId,
            },
          };
        }
      }

      // 5. Model soft cap (composite key prevents cross-provider collisions)
      if (input.tier !== "admin" && input.modelDailySoftCap !== undefined) {
        const usedM = daily.byModelToday[storedModelKey] || daily.byModelToday[rawComposite] || 0;
        const activeM = daily.activeByModel[storedModelKey] || 0;
        if (usedM + activeM >= input.modelDailySoftCap) {
          return {
            ok: false,
            statusCode: 429,
            payload: {
              error: `Daily quota reached for model "${input.modelId}".`,
              code: "model_quota_exceeded",
              errorType: "quota",
              scope: "model",
              resetAt: input.dailyResetAt,
              remaining: 0,
              limit: input.modelDailySoftCap,
              requestId: input.requestId,
            },
          };
        }
      }

      const reservation: QuotaReservation = {
        reservationId: `res_${crypto.randomBytes(8).toString("hex")}`,
        uid: input.uid,
        requestId: input.requestId,
        providerId: providerKey,
        modelId: modelKey,
        dateKey: input.dateKey,
        monthKey: input.monthKey,
        reservedAtMs: input.nowMs,
        status: "active",
        consumedBonus: daily.dailyUsed + daily.activeCount >= input.tierLimits.dailyRequests,
      };

      daily.activeCount += 1;
      daily.activeByProvider[providerKey] = (daily.activeByProvider[providerKey] || 0) + 1;
      daily.activeByModel[storedModelKey] = (daily.activeByModel[storedModelKey] || 0) + 1;
      daily.updatedAtMs = input.nowMs;

      monthly.activeCount += 1;
      monthly.updatedAtMs = input.nowMs;

      existingHits.push(input.nowMs);

      tx.set(dRef, daily as unknown as Record<string, unknown>);
      tx.set(mRef, monthly as unknown as Record<string, unknown>);
      tx.set(rRef, { uid: input.uid, timestamps: existingHits, updatedAtMs: input.nowMs });
      tx.set(
        this.reservationRef(input.uid, reservation.reservationId),
        reservation as unknown as Record<string, unknown>
      );

      return {
        ok: true,
        reservation,
        status: this.toStatus({ ...input, daily, monthly }),
      };
    });
  }

  async commitQuotaAtomic(params: {
    uid: string;
    reservationId: string;
    promptTokens: number;
    completionTokens: number;
    inputChars: number;
    outputChars: number;
    nowMs: number;
    dateKey: string;
    monthKey: string;
    maxHistoryPerUser: number;
  }): Promise<boolean> {
    const resRef = this.reservationRef(params.uid, params.reservationId);
    return this.db.runTransaction(async (tx) => {
      const resSnap = await tx.get(resRef);
      if (!resSnap.exists) return false;
      const res = resSnap.data() as unknown as QuotaReservation;
      if (!res || res.uid !== params.uid || res.status !== "active") return false;

      const dRef = this.dailyRef(params.uid, res.dateKey);
      const mRef = this.monthlyRef(params.uid, res.monthKey);
      const [dailySnap, monthlySnap] = await Promise.all([tx.get(dRef), tx.get(mRef)]);

      const daily = coerceDailyDoc(
        dailySnap.exists ? dailySnap.data() : undefined,
        params.uid,
        res.dateKey,
        params.nowMs
      );
      const monthly = coerceMonthlyDoc(
        monthlySnap.exists ? monthlySnap.data() : undefined,
        params.uid,
        res.monthKey,
        params.nowMs
      );

      const storedModelKey = compositeKeyForMap(res.providerId, res.modelId);
      const promptTokens = Math.max(0, Math.floor(params.promptTokens));
      const completionTokens = Math.max(0, Math.floor(params.completionTokens));
      const totalTokens = promptTokens + completionTokens;

      daily.activeCount = Math.max(0, daily.activeCount - 1);
      daily.activeByProvider[res.providerId] = Math.max(
        0,
        (daily.activeByProvider[res.providerId] || 0) - 1
      );
      daily.activeByModel[storedModelKey] = Math.max(
        0,
        (daily.activeByModel[storedModelKey] || 0) - 1
      );
      daily.dailyUsed += 1;
      daily.tokensUsedToday += totalTokens;
      daily.byProviderToday[res.providerId] = (daily.byProviderToday[res.providerId] || 0) + 1;
      daily.byModelToday[storedModelKey] = (daily.byModelToday[storedModelKey] || 0) + 1;
      daily.updatedAtMs = params.nowMs;

      monthly.activeCount = Math.max(0, monthly.activeCount - 1);
      monthly.monthlyUsed += 1;
      monthly.tokensUsedThisMonth += totalTokens;
      monthly.updatedAtMs = params.nowMs;

      const entryId = `led_${crypto.randomBytes(6).toString("hex")}`;
      const ledgerEntry = {
        id: entryId,
        uid: params.uid,
        requestId: res.requestId,
        providerId: res.providerId,
        modelId: res.modelId,
        status: "committed" as const,
        promptTokens,
        completionTokens,
        totalTokens,
        inputChars: Math.max(0, Math.floor(params.inputChars)),
        outputChars: Math.max(0, Math.floor(params.outputChars)),
        createdAt: new Date(params.nowMs).toISOString(),
        createdAtMs: params.nowMs,
      };

      tx.set(dRef, daily as unknown as Record<string, unknown>);
      tx.set(mRef, monthly as unknown as Record<string, unknown>);
      tx.set(resRef, { ...res, status: "committed", committedAtMs: params.nowMs });
      tx.set(this.ledgerCollection(params.uid).doc(entryId), ledgerEntry);
      return true;
    });
  }

  async releaseQuotaAtomic(params: {
    uid: string;
    reservationId: string;
    errorCode?: string;
    nowMs: number;
    maxHistoryPerUser: number;
  }): Promise<boolean> {
    const resRef = this.reservationRef(params.uid, params.reservationId);
    return this.db.runTransaction(async (tx) => {
      const resSnap = await tx.get(resRef);
      if (!resSnap.exists) return false;
      const res = resSnap.data() as unknown as QuotaReservation;
      if (!res || res.uid !== params.uid || res.status !== "active") return false;

      const dRef = this.dailyRef(params.uid, res.dateKey);
      const mRef = this.monthlyRef(params.uid, res.monthKey);
      const [dailySnap, monthlySnap] = await Promise.all([tx.get(dRef), tx.get(mRef)]);

      const daily = coerceDailyDoc(
        dailySnap.exists ? dailySnap.data() : undefined,
        params.uid,
        res.dateKey,
        params.nowMs
      );
      const monthly = coerceMonthlyDoc(
        monthlySnap.exists ? monthlySnap.data() : undefined,
        params.uid,
        res.monthKey,
        params.nowMs
      );

      const storedModelKey = compositeKeyForMap(res.providerId, res.modelId);
      daily.activeCount = Math.max(0, daily.activeCount - 1);
      daily.activeByProvider[res.providerId] = Math.max(
        0,
        (daily.activeByProvider[res.providerId] || 0) - 1
      );
      daily.activeByModel[storedModelKey] = Math.max(
        0,
        (daily.activeByModel[storedModelKey] || 0) - 1
      );
      daily.updatedAtMs = params.nowMs;

      monthly.activeCount = Math.max(0, monthly.activeCount - 1);
      monthly.updatedAtMs = params.nowMs;

      const entryId = `led_${crypto.randomBytes(6).toString("hex")}`;
      const ledgerEntry = stripUndefined({
        id: entryId,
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
        createdAt: new Date(params.nowMs).toISOString(),
        createdAtMs: params.nowMs,
        errorCode: params.errorCode,
      });

      tx.set(dRef, daily as unknown as Record<string, unknown>);
      tx.set(mRef, monthly as unknown as Record<string, unknown>);
      tx.set(resRef, { ...res, status: "released", releasedAtMs: params.nowMs });
      tx.set(this.ledgerCollection(params.uid).doc(entryId), ledgerEntry);
      return true;
    });
  }

  async grantRewardBonusAtomic(params: {
    uid: string;
    amount: number;
    dateKey: string;
    monthKey: string;
    nowMs: number;
  }): Promise<number> {
    const safeAmount = Math.max(0, Math.min(100, Math.floor(params.amount)));
    if (safeAmount <= 0) return 0;
    const dRef = this.dailyRef(params.uid, params.dateKey);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(dRef);
      const daily = coerceDailyDoc(
        snap.exists ? snap.data() : undefined,
        params.uid,
        params.dateKey,
        params.nowMs
      );
      daily.dailyRewardBonus += safeAmount;
      daily.updatedAtMs = params.nowMs;
      tx.set(dRef, daily as unknown as Record<string, unknown>);
      return daily.dailyRewardBonus;
    });
  }
}

// ---------------------------------------------------------------------------
// Milestone 4 — Firestore Reward Repository
//   users/{uid}/reward_sessions/{sessionId}
//   reward_transactions/{transactionId}   (global idempotency lock)
//   users/{uid}/reward_history/{entryId}
//   users/{uid}/reward_state/summary
// ---------------------------------------------------------------------------

export class FirestoreRewardRepository implements RewardRepository {
  private readonly db: FirestoreClientLike;

  constructor(db: FirestoreClientLike) {
    this.db = db;
  }

  private sessionRef(uid: string, sessionId: string) {
    return this.db.doc(
      `users/${safeFirestoreSegment(uid)}/reward_sessions/${assertSafeDocId(sessionId, "sessionId")}`
    );
  }

  private globalTxRef(transactionId: string) {
    return this.db.doc(`reward_transactions/${assertSafeDocId(transactionId, "transactionId")}`);
  }

  private summaryRef(uid: string) {
    return this.db.doc(`users/${safeFirestoreSegment(uid)}/reward_state/summary`);
  }

  private historyCol(uid: string) {
    return this.db.collection(`users/${safeFirestoreSegment(uid)}/reward_history`);
  }

  async getSession(uid: string, sessionId: string): Promise<RewardedAdSession | null> {
    const snap = await this.sessionRef(uid, sessionId).get();
    if (!snap.exists) return null;
    const data = snap.data() as unknown as RewardedAdSession;
    return data && data.uid === uid ? { ...data } : null;
  }

  async saveSession(session: RewardedAdSession): Promise<void> {
    await this.sessionRef(session.uid, session.sessionId).set(
      stripUndefined(session as unknown as Record<string, unknown>)
    );
  }

  private coerceActiveSessions(
    raw: unknown,
    nowMs: number
  ): Array<{ sessionId: string; expiresAtMs: number }> {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: Array<{ sessionId: string; expiresAtMs: number }> = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const id = typeof obj.sessionId === "string" ? obj.sessionId : "";
      const exp = Number(obj.expiresAtMs || 0);
      if (!id || seen.has(id) || !Number.isFinite(exp) || exp < nowMs) continue;
      seen.add(id);
      out.push({ sessionId: id, expiresAtMs: exp });
    }
    return out;
  }

  async issueSessionAtomic(params: {
    session: RewardedAdSession;
    dateKey: string;
    nowMs: number;
    maxRewardsPerDay: number;
    maxActiveSessions: number;
    cooldownSeconds: number;
  }): Promise<
    | { ok: true; session: RewardedAdSession }
    | { ok: false; statusCode: 429; error: string }
  > {
    const uid = params.session.uid;
    const sumRef = this.summaryRef(uid);
    const sRef = this.sessionRef(uid, params.session.sessionId);
    const expiresAtMs = Date.parse(params.session.expiresAt);

    return this.db.runTransaction(async (tx) => {
      const sumSnap = await tx.get(sumRef);
      const sumData = sumSnap.exists ? sumSnap.data() : undefined;

      const grantedToday =
        sumData?.lastDateKey === params.dateKey
          ? Math.max(0, Number(sumData.grantedToday || 0))
          : 0;
      if (grantedToday >= params.maxRewardsPerDay) {
        return {
          ok: false as const,
          statusCode: 429 as const,
          error: `Daily reward limit reached (${params.maxRewardsPerDay}/day). Resets at 00:00 UTC.`,
        };
      }

      const activeSessions = this.coerceActiveSessions(
        sumData?.activeSessions,
        params.nowMs
      );
      if (activeSessions.length >= params.maxActiveSessions) {
        return {
          ok: false as const,
          statusCode: 429 as const,
          error: "Too many active rewarded ad sessions. Please finish or wait for them to expire.",
        };
      }

      const lastRewardMs = Math.max(0, Number(sumData?.lastRewardAtMs || 0));
      const cooldownMs = params.cooldownSeconds * 1000;
      if (cooldownMs > 0 && lastRewardMs > 0 && params.nowMs - lastRewardMs < cooldownMs) {
        const waitSec = Math.ceil((cooldownMs - (params.nowMs - lastRewardMs)) / 1000);
        return {
          ok: false as const,
          statusCode: 429 as const,
          error: `Please wait ${waitSec}s before starting another rewarded ad.`,
        };
      }

      const nextActiveSessions = [
        ...activeSessions,
        { sessionId: params.session.sessionId, expiresAtMs },
      ];

      tx.set(
        sRef,
        stripUndefined(params.session as unknown as Record<string, unknown>)
      );
      tx.set(sumRef, {
        uid,
        lastDateKey:
          typeof sumData?.lastDateKey === "string"
            ? sumData.lastDateKey
            : params.dateKey,
        grantedToday:
          sumData?.lastDateKey === params.dateKey ? grantedToday : 0,
        lastRewardAtMs: lastRewardMs,
        activeSessions: nextActiveSessions,
        updatedAtMs: params.nowMs,
      });

      return {
        ok: true as const,
        session: { ...params.session },
      };
    });
  }

  async countActiveIssuedSessions(uid: string, nowMs: number): Promise<number> {
    const snap = await this.db
      .collection(`users/${safeFirestoreSegment(uid)}/reward_sessions`)
      .where("status", "==", "issued")
      .limit(20)
      .get();
    return snap.docs.filter((d) => {
      const data = d.data();
      return data?.uid === uid && Date.parse(String(data.expiresAt || "")) >= nowMs;
    }).length;
  }

  async countGrantedToday(uid: string, dateKey: string): Promise<number> {
    const snap = await this.summaryRef(uid).get();
    if (!snap.exists) return 0;
    const data = snap.data();
    return data?.lastDateKey === dateKey ? Math.max(0, Number(data.grantedToday || 0)) : 0;
  }

  async getLastRewardAtMs(uid: string): Promise<number> {
    const snap = await this.summaryRef(uid).get();
    if (!snap.exists) return 0;
    return Math.max(0, Number(snap.data()?.lastRewardAtMs || 0));
  }

  async hasTransaction(transactionId: string): Promise<boolean> {
    const snap = await this.globalTxRef(transactionId).get();
    return snap.exists;
  }

  async recordTransaction(record: RewardTransactionRecord): Promise<void> {
    const docId = `${record.transactionId}_${Date.now()}`;
    await this.historyCol(record.uid).doc(assertSafeDocId(docId, "rewardHistoryId")).set(
      stripUndefined({
        ...record,
        verifiedAtMs: Date.parse(record.verifiedAt) || Date.now(),
      })
    );
  }

  async claimVerifiedRewardAtomic(params: {
    uid: string;
    sessionId: string;
    transactionId: string;
    dateKey: string;
    nowMs: number;
    maxRewardsPerDay: number;
    cooldownSeconds: number;
    maxHistoryPerUser: number;
    creditDailyQuotaBonus?: boolean;
  }) {
    const sRef = this.sessionRef(params.uid, params.sessionId);
    const txRef = this.globalTxRef(params.transactionId);
    const sumRef = this.summaryRef(params.uid);
    const dailyQuotaRef = params.creditDailyQuotaBonus
      ? this.db.doc(
          `users/${safeFirestoreSegment(params.uid)}/quota_daily/${assertSafeDocId(params.dateKey, "dateKey")}`
        )
      : null;

    return this.db.runTransaction(async (tx) => {
      const [sSnap, txSnap, sumSnap, dailyQuotaSnap] = await Promise.all([
        tx.get(sRef),
        tx.get(txRef),
        tx.get(sumRef),
        dailyQuotaRef ? tx.get(dailyQuotaRef) : Promise.resolve(null),
      ]);

      if (!sSnap.exists) {
        return {
          ok: false as const,
          statusCode: 404 as const,
          error: "Rewarded ad session not found for this account.",
        };
      }
      const session = sSnap.data() as unknown as RewardedAdSession;
      if (!session || session.uid !== params.uid) {
        return {
          ok: false as const,
          statusCode: 404 as const,
          error: "Rewarded ad session not found for this account.",
        };
      }

      if (Date.parse(session.expiresAt) < params.nowMs) {
        const expiredActive = this.coerceActiveSessions(
          sumSnap.exists ? sumSnap.data()?.activeSessions : undefined,
          params.nowMs
        ).filter((item) => item.sessionId !== session.sessionId);
        tx.set(sRef, { ...session, status: "expired" });
        if (sumSnap.exists) {
          tx.set(
            sumRef,
            {
              ...(sumSnap.data() || {}),
              activeSessions: expiredActive,
              updatedAtMs: params.nowMs,
            }
          );
        }
        return {
          ok: false as const,
          statusCode: 410 as const,
          error: "Rewarded ad session has expired.",
        };
      }

      if (session.status !== "issued" || txSnap.exists) {
        const duplicateRecord: RewardTransactionRecord = {
          transactionId: params.transactionId,
          uid: params.uid,
          sessionId: session.sessionId,
          provider: session.provider,
          rewardType: "ai_quota_requests",
          rewardAmount: 0,
          status: "rejected_duplicate",
          dateKey: params.dateKey,
          verifiedAt: new Date(params.nowMs).toISOString(),
          reason: "Duplicate or replayed reward transaction rejected.",
        };
        const dupId = `${params.transactionId}_dup_${params.nowMs}`;
        tx.set(this.historyCol(params.uid).doc(dupId), {
          ...duplicateRecord,
          verifiedAtMs: params.nowMs,
        });
        return {
          ok: false as const,
          statusCode: 409 as const,
          duplicateRecord,
          error: "This reward transaction has already been claimed.",
        };
      }

      const sumData = sumSnap.exists ? sumSnap.data() : undefined;
      const grantedToday =
        sumData?.lastDateKey === params.dateKey ? Math.max(0, Number(sumData.grantedToday || 0)) : 0;
      if (grantedToday >= params.maxRewardsPerDay) {
        return {
          ok: false as const,
          statusCode: 429 as const,
          error: `Daily reward limit reached (${params.maxRewardsPerDay}/day).`,
        };
      }

      const lastRewardMs = Math.max(0, Number(sumData?.lastRewardAtMs || 0));
      const cooldownMs = params.cooldownSeconds * 1000;
      if (cooldownMs > 0 && lastRewardMs > 0 && params.nowMs - lastRewardMs < cooldownMs) {
        const waitSec = Math.ceil((cooldownMs - (params.nowMs - lastRewardMs)) / 1000);
        return {
          ok: false as const,
          statusCode: 429 as const,
          error: `Please wait ${waitSec}s before claiming another reward.`,
        };
      }

      const safeRewardAmount = Math.max(0, Math.min(100, Math.floor(session.rewardAmount)));
      const granted: RewardTransactionRecord = {
        transactionId: params.transactionId,
        uid: params.uid,
        sessionId: session.sessionId,
        provider: session.provider,
        rewardType: "ai_quota_requests",
        rewardAmount: safeRewardAmount,
        status: "granted",
        dateKey: params.dateKey,
        verifiedAt: new Date(params.nowMs).toISOString(),
      };

      let bonusBalanceToday: number | undefined;
      if (dailyQuotaRef && safeRewardAmount > 0) {
        const daily = coerceDailyDoc(
          dailyQuotaSnap && dailyQuotaSnap.exists ? dailyQuotaSnap.data() : undefined,
          params.uid,
          params.dateKey,
          params.nowMs
        );
        daily.dailyRewardBonus += safeRewardAmount;
        daily.updatedAtMs = params.nowMs;
        bonusBalanceToday = daily.dailyRewardBonus;
        tx.set(dailyQuotaRef, daily as unknown as Record<string, unknown>);
      }

      tx.set(sRef, { ...session, status: "verified" });
      tx.set(txRef, {
        ...granted,
        verifiedAtMs: params.nowMs,
      });
      tx.set(this.historyCol(params.uid).doc(params.transactionId), {
        ...granted,
        verifiedAtMs: params.nowMs,
      });
      const remainingActiveSessions = this.coerceActiveSessions(
        sumData?.activeSessions,
        params.nowMs
      ).filter((item) => item.sessionId !== session.sessionId);

      tx.set(sumRef, {
        uid: params.uid,
        lastDateKey: params.dateKey,
        grantedToday: grantedToday + 1,
        lastRewardAtMs: params.nowMs,
        activeSessions: remainingActiveSessions,
        updatedAtMs: params.nowMs,
      });

      return {
        ok: true as const,
        session: { ...session, status: "verified" as const },
        transaction: granted,
        ...(bonusBalanceToday !== undefined ? { bonusBalanceToday } : {}),
      };
    });
  }

  async getHistory(uid: string, limit: number): Promise<RewardTransactionRecord[]> {
    const capped = Math.max(1, Math.min(100, Math.floor(limit)));
    const snap = await this.historyCol(uid).orderBy("verifiedAtMs", "desc").limit(capped).get();
    return snap.docs
      .map((d) => d.data() as unknown as RewardTransactionRecord & { verifiedAtMs?: number })
      .filter((r) => r && r.uid === uid)
      .map(({ verifiedAtMs: _ignored, ...rest }) => rest as RewardTransactionRecord);
  }
}

// ---------------------------------------------------------------------------
// Milestone 5 — Firestore Upload Metadata Repository
//   users/{uid}/uploads/{fileId}
// ---------------------------------------------------------------------------

export class FirestoreUploadRepository implements UploadRepository {
  private static readonly STALE_UPLOAD_RESERVATION_MS = 60 * 60 * 1000;
  private readonly db: FirestoreClientLike;

  constructor(db: FirestoreClientLike) {
    this.db = db;
  }

  private col(uid: string) {
    return this.db.collection(`users/${safeFirestoreSegment(uid)}/uploads`);
  }

  private docRef(uid: string, fileId: string) {
    return this.db.doc(`users/${safeFirestoreSegment(uid)}/uploads/${assertSafeDocId(fileId, "fileId")}`);
  }

  private quotaRef(uid: string) {
    return this.db.doc(`users/${safeFirestoreSegment(uid)}/upload_quota/summary`);
  }

  private reservationRef(uid: string, reservationId: string) {
    return this.db.doc(
      `users/${safeFirestoreSegment(uid)}/upload_quota_reservations/${assertSafeDocId(reservationId, "reservationId")}`
    );
  }

  private async cleanupStaleQuotaReservations(ownerUid: string, nowMs: number): Promise<void> {
    const stale = await this.db
      .collection(`users/${safeFirestoreSegment(ownerUid)}/upload_quota_reservations`)
      .where("createdAtMs", "<=", nowMs - FirestoreUploadRepository.STALE_UPLOAD_RESERVATION_MS)
      .limit(200)
      .get();
    for (const reservation of stale.docs) {
      await this.releaseStorageReservation(ownerUid, reservation.id);
    }
  }

  async getMetadataForOwner(
    fileId: string,
    ownerUid: string,
    nowMs: number
  ): Promise<StoredUploadMetadata | null> {
    const snap = await this.docRef(ownerUid, fileId).get();
    if (!snap.exists) return null;
    const rec = snap.data() as unknown as StoredUploadMetadata;
    if (!rec || rec.ownerUid !== ownerUid || rec.status !== "active") return null;
    if (Date.parse(rec.expiresAt) <= nowMs) return null;
    return { ...rec };
  }

  async saveMetadata(record: StoredUploadMetadata): Promise<void> {
    await this.docRef(record.ownerUid, record.fileId).set(
      stripUndefined({
        ...record,
        createdAtMs: Date.parse(record.createdAt) || Date.now(),
        expiresAtMs: Date.parse(record.expiresAt) || Date.now(),
      })
    );
  }

  async reserveStorageQuota(params: {
    ownerUid: string;
    reservationId: string;
    sizeBytes: number;
    maxBytes: number;
    maxFiles: number;
    nowMs: number;
    initialSummary: UserUploadStorageSummary;
  }): Promise<"reserved" | "file_limit" | "byte_limit"> {
    await this.cleanupStaleQuotaReservations(params.ownerUid, params.nowMs);
    const quotaRef = this.quotaRef(params.ownerUid);
    const reservationRef = this.reservationRef(params.ownerUid, params.reservationId);
    return this.db.runTransaction(async (tx) => {
      const [quotaSnap, reservationSnap] = await Promise.all([
        tx.get(quotaRef),
        tx.get(reservationRef),
      ]);
      if (reservationSnap.exists) throw new Error("Upload reservation already exists.");
      const quota = quotaSnap.data();
      const activeFiles = quotaSnap.exists
        ? Number(quota?.activeFiles ?? 0)
        : params.initialSummary.fileCount;
      const activeBytes = quotaSnap.exists
        ? Number(quota?.activeBytes ?? 0)
        : params.initialSummary.usedBytes;
      const reservedFiles = Number(quota?.reservedFiles ?? 0);
      const reservedBytes = Number(quota?.reservedBytes ?? 0);
      if (activeFiles + reservedFiles + 1 > params.maxFiles) return "file_limit";
      if (activeBytes + reservedBytes + params.sizeBytes > params.maxBytes) return "byte_limit";
      tx.set(quotaRef, {
        activeFiles,
        activeBytes,
        reservedFiles: reservedFiles + 1,
        reservedBytes: reservedBytes + params.sizeBytes,
        maxFiles: params.maxFiles,
        maxBytes: params.maxBytes,
        updatedAtMs: params.nowMs,
      });
      tx.set(reservationRef, { sizeBytes: params.sizeBytes, createdAtMs: params.nowMs });
      return "reserved";
    });
  }

  async commitStorageReservation(reservationId: string, record: StoredUploadMetadata): Promise<void> {
    const quotaRef = this.quotaRef(record.ownerUid);
    const reservationRef = this.reservationRef(record.ownerUid, reservationId);
    const uploadRef = this.docRef(record.ownerUid, record.fileId);
    await this.db.runTransaction(async (tx) => {
      const [quotaSnap, reservationSnap, uploadSnap] = await Promise.all([
        tx.get(quotaRef),
        tx.get(reservationRef),
        tx.get(uploadRef),
      ]);
      if (!quotaSnap.exists || !reservationSnap.exists || uploadSnap.exists) {
        throw new Error("Upload reservation is no longer valid.");
      }
      const quota = quotaSnap.data() || {};
      const reservation = reservationSnap.data() || {};
      const reservedBytes = Number(reservation.sizeBytes ?? 0);
      tx.set(uploadRef, stripUndefined({
        ...record,
        createdAtMs: Date.parse(record.createdAt) || Date.now(),
        expiresAtMs: Date.parse(record.expiresAt) || Date.now(),
      }));
      tx.set(quotaRef, {
        ...quota,
        activeFiles: Number(quota.activeFiles ?? 0) + 1,
        activeBytes: Number(quota.activeBytes ?? 0) + record.sizeBytes,
        reservedFiles: Math.max(0, Number(quota.reservedFiles ?? 0) - 1),
        reservedBytes: Math.max(0, Number(quota.reservedBytes ?? 0) - reservedBytes),
        updatedAtMs: Date.now(),
      });
      tx.delete(reservationRef);
    });
  }

  async releaseStorageReservation(ownerUid: string, reservationId: string): Promise<void> {
    const quotaRef = this.quotaRef(ownerUid);
    const reservationRef = this.reservationRef(ownerUid, reservationId);
    await this.db.runTransaction(async (tx) => {
      const [quotaSnap, reservationSnap] = await Promise.all([
        tx.get(quotaRef),
        tx.get(reservationRef),
      ]);
      if (!reservationSnap.exists) return;
      const quota = quotaSnap.data() || {};
      const reservation = reservationSnap.data() || {};
      tx.set(quotaRef, {
        ...quota,
        reservedFiles: Math.max(0, Number(quota.reservedFiles ?? 0) - 1),
        reservedBytes: Math.max(0, Number(quota.reservedBytes ?? 0) - Number(reservation.sizeBytes ?? 0)),
        updatedAtMs: Date.now(),
      });
      tx.delete(reservationRef);
    });
  }

  async markStatus(
    fileId: string,
    ownerUid: string,
    status: "active" | "deleted" | "expired"
  ): Promise<boolean> {
    const ref = this.docRef(ownerUid, fileId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const data = snap.data();
      if (!data || data.ownerUid !== ownerUid) return false;
      const quotaRef = this.quotaRef(ownerUid);
      const quotaSnap = await tx.get(quotaRef);
      const quota = quotaSnap.data() || {};
      const wasCounted = data.status === "active";
      const shouldCount = status === "active";
      tx.set(ref, { ...data, status, updatedAtMs: Date.now() });
      if (quotaSnap.exists && wasCounted !== shouldCount) {
        const delta = shouldCount ? 1 : -1;
        const byteDelta = shouldCount ? Number(data.sizeBytes ?? 0) : -Number(data.sizeBytes ?? 0);
        tx.set(quotaRef, {
          ...quota,
          activeFiles: Math.max(0, Number(quota.activeFiles ?? 0) + delta),
          activeBytes: Math.max(0, Number(quota.activeBytes ?? 0) + byteDelta),
          updatedAtMs: Date.now(),
        });
      }
      return true;
    });
  }

  async listActiveForOwner(ownerUid: string, nowMs: number): Promise<StoredUploadMetadata[]> {
    const snap = await this.col(ownerUid)
      .where("status", "==", "active")
      .orderBy("createdAtMs", "desc")
      .limit(200)
      .get();
    return snap.docs
      .map((d) => d.data() as unknown as StoredUploadMetadata & { createdAtMs?: number; expiresAtMs?: number })
      .filter((r) => r && r.ownerUid === ownerUid && Date.parse(r.expiresAt) > nowMs)
      .map(({ createdAtMs: _c, expiresAtMs: _e, ...rest }) => rest as StoredUploadMetadata);
  }

  async getStorageSummary(
    ownerUid: string,
    maxBytes: number,
    maxFiles: number,
    nowMs: number
  ): Promise<UserUploadStorageSummary> {
    const snap = await this.col(ownerUid)
      .where("status", "==", "active")
      .limit(1000)
      .get();
    const active = snap.docs
      .map((doc) => doc.data() as unknown as StoredUploadMetadata & { expiresAtMs?: number })
      .filter((record) => record && record.ownerUid === ownerUid && Date.parse(record.expiresAt) > nowMs);
    const usedBytes = active.reduce((sum, item) => sum + item.sizeBytes, 0);
    return {
      uid: ownerUid,
      fileCount: active.length,
      usedBytes,
      maxBytes,
      remainingBytes: Math.max(0, maxBytes - usedBytes),
      maxFiles,
    };
  }

  async listExpiredActive(nowMs: number, limit = 50): Promise<StoredUploadMetadata[]> {
    if (typeof this.db.collectionGroup !== "function") {
      return [];
    }
    const capped = Math.max(1, Math.min(200, Math.floor(limit)));
    const snap = await this.db
      .collectionGroup("uploads")
      .where("status", "==", "active")
      .where("expiresAtMs", "<=", nowMs)
      .orderBy("expiresAtMs", "asc")
      .limit(capped)
      .get();
    return snap.docs
      .map((d) => d.data() as unknown as StoredUploadMetadata & { createdAtMs?: number; expiresAtMs?: number })
      .filter((r) => Boolean(r && r.ownerUid && r.fileId && r.status === "active"))
      .map(({ createdAtMs: _c, expiresAtMs: _e, ...rest }) => rest as StoredUploadMetadata);
  }

  async listExpiredForOwner(
    ownerUid: string,
    nowMs: number,
    limit = 20
  ): Promise<StoredUploadMetadata[]> {
    const capped = Math.max(1, Math.min(100, Math.floor(limit)));
    const snap = await this.col(ownerUid)
      .where("status", "==", "active")
      .orderBy("createdAtMs", "desc")
      .limit(100)
      .get();
    return snap.docs
      .map((d) => d.data() as unknown as StoredUploadMetadata & { createdAtMs?: number; expiresAtMs?: number })
      .filter((r) => r && r.ownerUid === ownerUid && Date.parse(r.expiresAt) <= nowMs)
      .slice(0, capped)
      .map(({ createdAtMs: _c, expiresAtMs: _e, ...rest }) => rest as StoredUploadMetadata);
  }
}

// ---------------------------------------------------------------------------
// Milestone 6 — Firestore Notification Repository
//   users/{uid}/devices/{deviceId}
//   users/{uid}/notification_prefs/settings
//   users/{uid}/notifications/{notificationId}
//   notification_targets/{uid}
// ---------------------------------------------------------------------------

export class FirestoreNotificationRepository implements NotificationRepository {
  private readonly db: FirestoreClientLike;

  constructor(db: FirestoreClientLike) {
    this.db = db;
  }

  private devicesCol(uid: string) {
    return this.db.collection(`users/${safeFirestoreSegment(uid)}/devices`);
  }

  private deviceRef(uid: string, deviceId: string) {
    return this.db.doc(
      `users/${safeFirestoreSegment(uid)}/devices/${assertSafeDocId(deviceId, "deviceId")}`
    );
  }

  private prefsRef(uid: string) {
    return this.db.doc(`users/${safeFirestoreSegment(uid)}/notification_prefs/settings`);
  }

  private historyCol(uid: string) {
    return this.db.collection(`users/${safeFirestoreSegment(uid)}/notifications`);
  }

  private targetRef(uid: string) {
    return this.db.doc(`notification_targets/${safeFirestoreSegment(uid)}`);
  }

  async upsertDevice(
    record: RegisteredDeviceToken,
    maxDevicesPerUser: number
  ): Promise<RegisteredDeviceToken> {
    const existingSnap = await this.devicesCol(record.uid).limit(maxDevicesPerUser + 5).get();
    const existingDocs = existingSnap.docs.map((d) => d.data() as unknown as RegisteredDeviceToken);
    const alreadyExists = existingDocs.some((d) => d.deviceId === record.deviceId);
    if (!alreadyExists && existingDocs.length >= maxDevicesPerUser) {
      const oldest = existingDocs.sort(
        (a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt)
      )[0];
      if (oldest) {
        await this.deviceRef(record.uid, oldest.deviceId).delete();
      }
    }

    await this.deviceRef(record.uid, record.deviceId).set(
      stripUndefined(record as unknown as Record<string, unknown>)
    );
    await this.targetRef(record.uid).set({
      uid: record.uid,
      hasActiveDevices: true,
      updatedAtMs: Date.parse(record.updatedAt) || Date.now(),
    });
    return { ...record };
  }

  async removeDevice(uid: string, deviceId: string): Promise<boolean> {
    const ref = this.deviceRef(uid, deviceId);
    const snap = await ref.get();
    if (!snap.exists) return false;
    await ref.delete();
    const remaining = await this.devicesCol(uid).limit(1).get();
    if (remaining.docs.length === 0) {
      await this.targetRef(uid).delete();
    }
    return true;
  }

  async listUserDevices(uid: string): Promise<RegisteredDeviceToken[]> {
    const snap = await this.devicesCol(uid).limit(25).get();
    return snap.docs
      .map((d) => d.data() as unknown as RegisteredDeviceToken)
      .filter((d) => d && d.uid === uid);
  }

  async cleanupInvalidTokensForUser(uid: string, failedTokens: string[]): Promise<number> {
    if (failedTokens.length === 0) return 0;
    const failedSet = new Set(failedTokens);
    const devices = await this.listUserDevices(uid);
    let removed = 0;
    for (const d of devices) {
      if (failedSet.has(d.token)) {
        await this.removeDevice(uid, d.deviceId);
        removed += 1;
      }
    }
    return removed;
  }

  async getPreferences(uid: string): Promise<UserNotificationPreferences | null> {
    const snap = await this.prefsRef(uid).get();
    if (!snap.exists) return null;
    const data = snap.data() as unknown as UserNotificationPreferences;
    return data && data.uid === uid
      ? { uid: data.uid, categories: { ...data.categories }, updatedAt: data.updatedAt }
      : null;
  }

  async savePreferences(prefs: UserNotificationPreferences): Promise<UserNotificationPreferences> {
    await this.prefsRef(prefs.uid).set(stripUndefined(prefs as unknown as Record<string, unknown>));
    return { uid: prefs.uid, categories: { ...prefs.categories }, updatedAt: prefs.updatedAt };
  }

  async appendHistory(item: NotificationHistoryItem): Promise<void> {
    await this.historyCol(item.uid)
      .doc(assertSafeDocId(item.notificationId, "notificationId"))
      .set(
        stripUndefined({
          ...item,
          createdAtMs: Date.parse(item.createdAt) || Date.now(),
        })
      );
  }

  async getHistory(uid: string, limit: number): Promise<NotificationHistoryItem[]> {
    const capped = Math.max(1, Math.min(200, Math.floor(limit)));
    const snap = await this.historyCol(uid).orderBy("createdAtMs", "desc").limit(capped).get();
    return snap.docs
      .map((d) => d.data() as unknown as NotificationHistoryItem & { createdAtMs?: number })
      .filter((n) => n && n.uid === uid)
      .map(({ createdAtMs: _ignored, ...rest }) => rest as NotificationHistoryItem);
  }

  async markRead(uid: string, notificationId: string): Promise<boolean> {
    const ref = this.historyCol(uid).doc(assertSafeDocId(notificationId, "notificationId"));
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const data = snap.data();
      if (!data || data.uid !== uid) return false;
      tx.set(ref, { ...data, read: true });
      return true;
    });
  }

  async listBroadcastTargetUids(limit = 500): Promise<string[]> {
    const snap = await this.db
      .collection("notification_targets")
      .where("hasActiveDevices", "==", true)
      .limit(Math.max(1, Math.min(1000, limit)))
      .get();
    return snap.docs
      .map((d) => String(d.data()?.uid || ""))
      .filter(Boolean);
  }
}
