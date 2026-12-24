/**
 * Unified contracts for JARVIS Mobile Milestones 2–7.
 *
 * Milestone 8 (JARVIS Central Admin UI / dashboard) is intentionally NOT built here;
 * these schemas define the secret-free, server-authoritative API contracts that a
 * future Central Admin portal can safely consume via verified admin endpoints.
 */

import type {
  AppUpdateInfoConfig,
  CloudStoragePolicyConfig,
  MaintenanceConfig,
  ManagedUsageLimitsConfig,
  OfficialCompanyIdentity,
  ProviderLimitPolicy,
  RetentionPolicyConfig,
} from "./jarvis";

// ---------------------------------------------------------------------------
// Milestone 2 — Central Configuration Architecture
// ---------------------------------------------------------------------------

export interface FeatureFlagsConfig {
  managedAiEnabled: boolean;
  personalByokEnabled: boolean;
  rewardedAdsEnabled: boolean;
  uploadsEnabled: boolean;
  notificationsEnabled: boolean;
  streamingEnabled: boolean;
  fallbackRoutingEnabled: boolean;
  announcementsEnabled: boolean;
}

export interface ModelAvailabilityEntry {
  modelId: string;
  providerId: string;
  enabled: boolean;
  minTier: "user" | "admin";
  deprecated?: boolean;
  replacementModelId?: string;
  dailySoftCap?: number;
  notes?: string;
}

export interface RewardedAdsConfig {
  enabled: boolean;
  /**
   * Provider-neutral mode. AdSense prohibits incentivized/rewarded clicks inside
   * WebViews and cannot cryptographically verify completions without SSV.
   * Defaults to "disabled" unless a server-verifiable provider is configured.
   */
  providerMode: "disabled" | "ssv_hmac" | "admob_ssv_contract" | "adsense_policy_blocked";
  rewardRequestsPerCompletion: number;
  maxRewardsPerDay: number;
  sessionTtlSeconds: number;
  cooldownSeconds: number;
  policyNotice: string;
}

export interface NotificationChannelConfig {
  enabled: boolean;
  fcmConfigured: boolean;
  categories: {
    announcements: boolean;
    appUpdates: boolean;
    quotaAlerts: boolean;
    rewardAlerts: boolean;
    systemAlerts: boolean;
  };
  maxDevicesPerUser: number;
  historyRetentionCount: number;
}

export interface AnnouncementItem {
  id: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  active: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
  actionLabel?: string;
  actionDeepLink?: string;
}

export interface UploadPolicyConfig {
  enabled: boolean;
  maxFileSizeBytes: number;
  maxUserStorageBytes: number;
  maxFilesPerUser: number;
  allowedMimeTypes: string[];
  allowedExtensions: string[];
  signedUrlTtlSeconds: number;
  tempTtlSeconds: number;
}

export interface CentralPlatformConfigV2 {
  schemaVersion: 2;
  configVersion: string;
  updatedAt: string;
  updatedByUid: string | null;
  identity: OfficialCompanyIdentity;
  featureFlags: FeatureFlagsConfig;
  maintenance: MaintenanceConfig;
  appUpdate: AppUpdateInfoConfig;
  providers: {
    defaultProvider: string;
    fallbackOrder: string[];
    limits: Record<string, ProviderLimitPolicy>;
  };
  models: {
    defaultModel: string;
    fallbackModel: string;
    availability: ModelAvailabilityEntry[];
  };
  quotas: {
    user: ManagedUsageLimitsConfig;
    admin: ManagedUsageLimitsConfig;
  };
  ads: RewardedAdsConfig;
  notifications: NotificationChannelConfig;
  uploads: UploadPolicyConfig;
  retention: RetentionPolicyConfig;
  storage: CloudStoragePolicyConfig;
  announcements: AnnouncementItem[];
}

export interface PublicPlatformConfigV2Response {
  schemaVersion: 2;
  configVersion: string;
  updatedAt: string;
  identity: OfficialCompanyIdentity;
  featureFlags: FeatureFlagsConfig;
  maintenance: MaintenanceConfig;
  appUpdate: AppUpdateInfoConfig;
  providers: {
    defaultProvider: string;
    fallbackOrder: string[];
    enabledProviders: string[];
  };
  models: {
    defaultModel: string;
    fallbackModel: string;
    availability: ModelAvailabilityEntry[];
  };
  quotas: {
    user: ManagedUsageLimitsConfig;
    admin?: ManagedUsageLimitsConfig;
  };
  ads: RewardedAdsConfig;
  notifications: Omit<NotificationChannelConfig, "fcmConfigured"> & {
    fcmAvailable: boolean;
  };
  uploads: UploadPolicyConfig;
  retention: RetentionPolicyConfig;
  storage: CloudStoragePolicyConfig;
  announcements: AnnouncementItem[];
  isAdmin: boolean;
  upstreamNotice: string;
}

// ---------------------------------------------------------------------------
// Milestone 3 — Server-Side AI Quota & Usage System
// ---------------------------------------------------------------------------

export interface QuotaBucketKey {
  dateKey: string; // YYYY-MM-DD in UTC
  monthKey: string; // YYYY-MM in UTC
  dailyResetAt: string; // ISO UTC timestamp
  monthlyResetAt: string; // ISO UTC timestamp
}

export interface UsageLedgerEntry {
  id: string;
  uid: string;
  requestId: string;
  providerId: string;
  modelId: string;
  status: "committed" | "released" | "failed_upstream";
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  inputChars: number;
  outputChars: number;
  createdAt: string;
  errorCode?: string;
}

export interface UserQuotaStatus {
  uid: string;
  tier: "user" | "admin";
  timezone: "UTC";
  dateKey: string;
  monthKey: string;
  dailyResetAt: string;
  monthlyResetAt: string;
  dailyUsed: number;
  dailyBaseLimit: number;
  dailyRewardBonus: number;
  dailyEffectiveLimit: number;
  dailyRemaining: number;
  monthlyUsed: number;
  monthlyLimit: number;
  monthlyRemaining: number;
  tokensUsedToday: number;
  tokensUsedThisMonth: number;
  activeReservations: number;
  byProviderToday: Record<string, number>;
  byModelToday: Record<string, number>;
}

export interface QuotaReservation {
  reservationId: string;
  uid: string;
  requestId: string;
  providerId: string;
  modelId: string;
  dateKey: string;
  monthKey: string;
  reservedAtMs: number;
  status: "active" | "committed" | "released";
  consumedBonus: boolean;
}

export interface QuotaExceededPayload {
  error: string;
  code: "quota_exceeded" | "rate_limited" | "model_quota_exceeded" | "provider_quota_exceeded";
  errorType: "quota";
  scope: "daily" | "monthly" | "provider" | "model" | "minute";
  resetAt: string;
  retryAfterSeconds?: number;
  remaining: number;
  limit: number;
  requestId?: string;
}

// ---------------------------------------------------------------------------
// Milestone 4 — Rewarded Ads (Provider-Neutral + Server Verification)
// ---------------------------------------------------------------------------

export type RewardedAdClientState =
  | "idle"
  | "loading"
  | "unavailable"
  | "showing"
  | "verifying"
  | "rewarded"
  | "failed";

export interface RewardedAdSession {
  sessionId: string;
  uid: string;
  nonce: string;
  provider: string;
  rewardAmount: number;
  createdAt: string;
  expiresAt: string;
  status: "issued" | "verified" | "expired" | "rejected";
}

export interface RewardTransactionRecord {
  transactionId: string;
  uid: string;
  sessionId: string;
  provider: string;
  rewardType: "ai_quota_requests";
  rewardAmount: number;
  status: "granted" | "rejected_duplicate" | "rejected_invalid";
  dateKey: string;
  verifiedAt: string;
  reason?: string;
}

// ---------------------------------------------------------------------------
// Milestone 5 — Image & File Upload Management
// ---------------------------------------------------------------------------

export interface StoredUploadMetadata {
  fileId: string;
  ownerUid: string;
  originalName: string;
  sanitizedName: string;
  extension: string;
  mimeType: string;
  detectedMimeType: string;
  sizeBytes: number;
  sha256: string;
  kind: "image" | "document" | "temp_upload";
  storageBackend: "local_sandbox" | "firebase_storage" | "firebase_storage_contract";
  createdAt: string;
  expiresAt: string;
  status: "active" | "deleted" | "expired";
}

export interface UserUploadStorageSummary {
  uid: string;
  fileCount: number;
  usedBytes: number;
  maxBytes: number;
  remainingBytes: number;
  maxFiles: number;
}

// ---------------------------------------------------------------------------
// Milestone 6 — Notification Infrastructure
// ---------------------------------------------------------------------------

export type NotificationCategory =
  | "announcements"
  | "app_updates"
  | "quota_alerts"
  | "reward_alerts"
  | "system_alerts";

export interface RegisteredDeviceToken {
  deviceId: string;
  uid: string;
  token: string;
  platform: "android" | "ios" | "web";
  appVersion?: string;
  registeredAt: string;
  updatedAt: string;
  active: boolean;
}

export interface UserNotificationPreferences {
  uid: string;
  categories: Record<NotificationCategory, boolean>;
  updatedAt: string;
}

export interface NotificationHistoryItem {
  notificationId: string;
  uid: string;
  category: NotificationCategory;
  title: string;
  body: string;
  deepLink?: string;
  deliveryStatus: "delivered" | "queued_unconfigured" | "skipped_preferences" | "failed";
  createdAt: string;
  read: boolean;
  metadata?: Record<string, string>;
}

export interface AdminNotificationDispatchRequest {
  target: { mode: "user"; uid: string } | { mode: "broadcast_active_devices" };
  category: NotificationCategory;
  title: string;
  body: string;
  deepLink?: string;
  metadata?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Milestone 7 — AI Provider Reliability & Tracing
// ---------------------------------------------------------------------------

export type ProviderCircuitState = "closed" | "open" | "half_open";

export interface ProviderHealthSnapshot {
  providerId: string;
  circuitState: ProviderCircuitState;
  consecutiveFailures: number;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
  openUntil: string | null;
  totalRequests: number;
  totalFailures: number;
  averageLatencyMs: number;
}

export interface NormalizedApiErrorResponse {
  error: string;
  code: string;
  errorType: "auth" | "quota" | "model" | "network" | "unsupported" | "other";
  statusCode: number;
  requestId: string;
  retryable: boolean;
  retryAfterSeconds?: number;
}
