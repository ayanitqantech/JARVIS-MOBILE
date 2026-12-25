import type {
  CentralPlatformConfigV2,
  NotificationHistoryItem,
  QuotaExceededPayload,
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
import type { ManagedUsageLimitsConfig, ProviderLimitPolicy } from "../../src/types/jarvis";

// ---------------------------------------------------------------------------
// Minimal Firestore-like transaction contract (works with firebase-admin & fakes)
// ---------------------------------------------------------------------------

export interface FirestoreDocSnapshotLike {
  readonly exists: boolean;
  readonly id: string;
  data(): Record<string, unknown> | undefined;
}

export interface FirestoreDocRefLike {
  readonly path: string;
  readonly id: string;
  get(): Promise<FirestoreDocSnapshotLike>;
  set(data: Record<string, unknown>, options?: { merge?: boolean }): Promise<unknown>;
  delete(): Promise<unknown>;
}

export interface FirestoreQuerySnapshotLike {
  readonly docs: FirestoreDocSnapshotLike[];
}

export interface FirestoreQueryLike {
  where(field: string, op: string, value: unknown): FirestoreQueryLike;
  orderBy(field: string, direction?: "asc" | "desc"): FirestoreQueryLike;
  limit(count: number): FirestoreQueryLike;
  get(): Promise<FirestoreQuerySnapshotLike>;
}

export interface FirestoreCollectionRefLike extends FirestoreQueryLike {
  doc(id: string): FirestoreDocRefLike;
}

export interface FirestoreTransactionLike {
  get(ref: FirestoreDocRefLike): Promise<FirestoreDocSnapshotLike>;
  set(
    ref: FirestoreDocRefLike,
    data: Record<string, unknown>,
    options?: { merge?: boolean }
  ): unknown;
  delete(ref: FirestoreDocRefLike): unknown;
}

export interface FirestoreClientLike {
  doc(path: string): FirestoreDocRefLike;
  collection(path: string): FirestoreCollectionRefLike;
  collectionGroup?(collectionId: string): FirestoreQueryLike;
  runTransaction<T>(fn: (tx: FirestoreTransactionLike) => Promise<T>): Promise<T>;
}

// ---------------------------------------------------------------------------
// Milestone 2 — Central Config Repository
// ---------------------------------------------------------------------------

export interface ConfigRepository {
  load(): Promise<CentralPlatformConfigV2 | null>;
  save(config: CentralPlatformConfigV2): Promise<void>;
}

// ---------------------------------------------------------------------------
// Milestone 3 — Quota & Usage Repository
// ---------------------------------------------------------------------------

export interface QuotaReserveInput {
  uid: string;
  tier: "user" | "admin";
  providerId: string;
  modelId: string;
  requestId: string;
  nowMs: number;
  dateKey: string;
  monthKey: string;
  dailyResetAt: string;
  monthlyResetAt: string;
  tierLimits: ManagedUsageLimitsConfig;
  providerPolicy?: ProviderLimitPolicy;
  modelDailySoftCap?: number;
}

export type QuotaReserveRepoResult =
  | { ok: true; reservation: QuotaReservation; status: UserQuotaStatus }
  | { ok: false; statusCode: 429; payload: QuotaExceededPayload };

export interface QuotaRepository {
  getStatus(params: {
    uid: string;
    tier: "user" | "admin";
    nowMs: number;
    dateKey: string;
    monthKey: string;
    dailyResetAt: string;
    monthlyResetAt: string;
    tierLimits: ManagedUsageLimitsConfig;
  }): Promise<UserQuotaStatus>;
  getHistory(uid: string, limit: number): Promise<UsageLedgerEntry[]>;
  reserveQuotaAtomic(input: QuotaReserveInput): Promise<QuotaReserveRepoResult>;
  commitQuotaAtomic(params: {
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
  }): Promise<boolean>;
  releaseQuotaAtomic(params: {
    uid: string;
    reservationId: string;
    errorCode?: string;
    nowMs: number;
    maxHistoryPerUser: number;
  }): Promise<boolean>;
  grantRewardBonusAtomic(params: {
    uid: string;
    amount: number;
    dateKey: string;
    monthKey: string;
    nowMs: number;
  }): Promise<number>;
}

// ---------------------------------------------------------------------------
// Milestone 4 — Rewarded Ads Repository
// ---------------------------------------------------------------------------

export interface RewardRepository {
  getSession(uid: string, sessionId: string): Promise<RewardedAdSession | null>;
  saveSession(session: RewardedAdSession): Promise<void>;
  /**
   * Atomically enforces daily reward limits, active-session limits, and cooldown,
   * then writes the new session and updates the active-session tracker inside one transaction.
   */
  issueSessionAtomic(params: {
    session: RewardedAdSession;
    dateKey: string;
    nowMs: number;
    maxRewardsPerDay: number;
    maxActiveSessions: number;
    cooldownSeconds: number;
  }): Promise<
    | { ok: true; session: RewardedAdSession }
    | { ok: false; statusCode: 429; error: string }
  >;
  countActiveIssuedSessions(uid: string, nowMs: number): Promise<number>;
  countGrantedToday(uid: string, dateKey: string): Promise<number>;
  getLastRewardAtMs(uid: string): Promise<number>;
  hasTransaction(transactionId: string): Promise<boolean>;
  recordTransaction(record: RewardTransactionRecord, maxHistoryPerUser: number): Promise<void>;
  /**
   * Atomically verifies session ownership/state, idempotency of `transactionId`,
   * daily cap, and cooldown, then marks session verified + records granted transaction.
   * When `creditDailyQuotaBonus` is true, also increments `users/{uid}/quota_daily/{dateKey}`
   * inside the same transaction so a crash cannot burn a reward without crediting quota.
   */
  claimVerifiedRewardAtomic(params: {
    uid: string;
    sessionId: string;
    transactionId: string;
    dateKey: string;
    nowMs: number;
    maxRewardsPerDay: number;
    cooldownSeconds: number;
    maxHistoryPerUser: number;
    creditDailyQuotaBonus?: boolean;
  }): Promise<
    | {
        ok: true;
        session: RewardedAdSession;
        transaction: RewardTransactionRecord;
        bonusBalanceToday?: number;
      }
    | {
        ok: false;
        statusCode: 404 | 409 | 410 | 429;
        error: string;
        duplicateRecord?: RewardTransactionRecord;
      }
  >;
  getHistory(uid: string, limit: number): Promise<RewardTransactionRecord[]>;
}

// ---------------------------------------------------------------------------
// Milestone 5 — Upload Metadata & Binary Storage Repositories
// ---------------------------------------------------------------------------

export interface FileBinaryStorageProvider {
  readonly backendName: "local_sandbox" | "firebase_storage";
  putObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    content: Buffer;
    mimeType: string;
    sha256: string;
  }): Promise<{ ok: true } | { ok: false; statusCode: number; error: string }>;
  getObject(params: {
    ownerUid: string;
    fileId: string;
    ext: string;
    expectedSizeBytes: number;
  }): Promise<{ ok: true; buffer: Buffer } | { ok: false; statusCode: number; error: string }>;
  deleteObject(params: { ownerUid: string; fileId: string; ext: string }): Promise<boolean>;
}

export interface UploadRepository {
  getMetadataForOwner(
    fileId: string,
    ownerUid: string,
    nowMs: number
  ): Promise<StoredUploadMetadata | null>;
  saveMetadata(record: StoredUploadMetadata): Promise<void>;
  reserveStorageQuota(params: {
    ownerUid: string;
    reservationId: string;
    sizeBytes: number;
    maxBytes: number;
    maxFiles: number;
    nowMs: number;
    initialSummary: UserUploadStorageSummary;
  }): Promise<"reserved" | "file_limit" | "byte_limit">;
  commitStorageReservation(reservationId: string, record: StoredUploadMetadata): Promise<void>;
  releaseStorageReservation(ownerUid: string, reservationId: string): Promise<void>;
  markStatus(
    fileId: string,
    ownerUid: string,
    status: "active" | "deleted" | "expired"
  ): Promise<boolean>;
  listActiveForOwner(ownerUid: string, nowMs: number): Promise<StoredUploadMetadata[]>;
  getStorageSummary(
    ownerUid: string,
    maxBytes: number,
    maxFiles: number,
    nowMs: number
  ): Promise<UserUploadStorageSummary>;
  listExpiredActive(nowMs: number, limit?: number): Promise<StoredUploadMetadata[]>;
  listExpiredForOwner?(
    ownerUid: string,
    nowMs: number,
    limit?: number
  ): Promise<StoredUploadMetadata[]>;
}

// ---------------------------------------------------------------------------
// Milestone 6 — Notification Infrastructure Repository
// ---------------------------------------------------------------------------

export interface NotificationRepository {
  upsertDevice(
    record: RegisteredDeviceToken,
    maxDevicesPerUser: number
  ): Promise<RegisteredDeviceToken>;
  removeDevice(uid: string, deviceId: string): Promise<boolean>;
  listUserDevices(uid: string): Promise<RegisteredDeviceToken[]>;
  cleanupInvalidTokensForUser(uid: string, failedTokens: string[]): Promise<number>;
  getPreferences(uid: string): Promise<UserNotificationPreferences | null>;
  savePreferences(prefs: UserNotificationPreferences): Promise<UserNotificationPreferences>;
  appendHistory(item: NotificationHistoryItem, retentionLimit: number): Promise<void>;
  getHistory(uid: string, limit: number): Promise<NotificationHistoryItem[]>;
  markRead(uid: string, notificationId: string): Promise<boolean>;
  listBroadcastTargetUids(limit?: number): Promise<string[]>;
}

export interface PlatformRepositories {
  readonly mode: "memory" | "firestore";
  config: ConfigRepository;
  quota: QuotaRepository;
  rewards: RewardRepository;
  uploads: UploadRepository;
  binaryStore: FileBinaryStorageProvider;
  notifications: NotificationRepository;
}
