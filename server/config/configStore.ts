import type {
  AnnouncementItem,
  CentralPlatformConfigV2,
  FeatureFlagsConfig,
  ModelAvailabilityEntry,
  NotificationChannelConfig,
  PublicPlatformConfigV2Response,
  RewardedAdsConfig,
  UploadPolicyConfig,
} from "../../src/types/platformMilestones";
import type {
  AppUpdateInfoConfig,
  CloudStoragePolicyConfig,
  MaintenanceConfig,
  ManagedUsageLimitsConfig,
  OfficialCompanyIdentity,
  ProviderLimitPolicy,
  RetentionPolicyConfig,
} from "../../src/types/jarvis";
import type { ConfigRepository } from "../storage/repositories";

export const DEFAULT_IDENTITY: OfficialCompanyIdentity = {
  creator: "Ajmain Adil",
  founderAndCeo: "Ajmain Adil",
  company: "Ayan Itqan Tech",
  product: "JARVIS AI",
  project: "JARVIS Mobile",
  attribution: "Developed by Ayan Itqan Tech",
};

export const DEFAULT_USER_QUOTA_LIMITS: ManagedUsageLimitsConfig = {
  dailyRequests: 500,
  monthlyRequests: 10_000,
  perChatRequests: 250,
  maxInputChars: 32_000,
  maxOutputChars: 32_000,
  dailyTotalChars: 2_000_000,
  monthlyTotalChars: 30_000_000,
  cooldownMs: 500,
  requestsPerMinute: 60,
  modelsRequestsPerMinute: 30,
  maxMessages: 120,
  maxCompletionTokens: 8_192,
};

export const DEFAULT_ADMIN_QUOTA_LIMITS: ManagedUsageLimitsConfig = {
  dailyRequests: 2_000,
  monthlyRequests: 50_000,
  perChatRequests: 1_000,
  maxInputChars: 64_000,
  maxOutputChars: 64_000,
  dailyTotalChars: 10_000_000,
  monthlyTotalChars: 200_000_000,
  cooldownMs: 0,
  requestsPerMinute: 120,
  modelsRequestsPerMinute: 60,
  maxMessages: 200,
  maxCompletionTokens: 8_192,
};

export const DEFAULT_PROVIDER_LIMITS: Record<string, ProviderLimitPolicy> = {
  groq: {
    enabled: true,
    requestsPerMinute: 30,
    dailyRequestsSoftCap: 1_000,
    maxCompletionTokens: 8_192,
    notes: "Subject to Groq free-tier RPM/TPM/RPD limits per API key and model.",
  },
  gemini: {
    enabled: true,
    requestsPerMinute: 15,
    dailyRequestsSoftCap: 1_500,
    maxCompletionTokens: 8_192,
    notes: "Subject to Google AI Studio free-tier or project quota limits.",
  },
  openrouter: {
    enabled: true,
    requestsPerMinute: 20,
    dailyRequestsSoftCap: 200,
    maxCompletionTokens: 8_192,
    notes: "Subject to OpenRouter :free model rate limits or account credit balance.",
  },
  cloudflare: {
    enabled: true,
    requestsPerMinute: 30,
    dailyRequestsSoftCap: 1_000,
    maxCompletionTokens: 4_096,
    notes: "Subject to Cloudflare Workers AI daily neuron allowance.",
  },
};

export const DEFAULT_MODEL_AVAILABILITY: ModelAvailabilityEntry[] = [
  {
    modelId: "llama-3.3-70b-versatile",
    providerId: "groq",
    enabled: true,
    minTier: "user",
    dailySoftCap: 300,
    notes: "Primary fast reasoning model via Groq.",
  },
  {
    modelId: "gemini-2.5-flash",
    providerId: "gemini",
    enabled: true,
    minTier: "user",
    dailySoftCap: 400,
    notes: "Multimodal default fallback model.",
  },
];

export const DEFAULT_ADS_CONFIG: RewardedAdsConfig = {
  enabled: false,
  providerMode: "disabled",
  rewardRequestsPerCompletion: 10,
  maxRewardsPerDay: 5,
  sessionTtlSeconds: 300,
  cooldownSeconds: 60,
  policyNotice:
    "Advertising is disabled in this development phase. Google AdSense is not used inside WebViews, and bonus quota rewards stay disabled until a server-verifiable mobile ad provider (such as AdMob SSV) is implemented and configured.",
};

export const DEFAULT_UPLOAD_POLICY: UploadPolicyConfig = {
  enabled: true,
  maxFileSizeBytes: 10 * 1024 * 1024,
  maxUserStorageBytes: 50 * 1024 * 1024,
  maxFilesPerUser: 100,
  allowedMimeTypes: [
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/pdf",
    "text/plain",
    "text/markdown",
    "application/json",
  ],
  allowedExtensions: [".png", ".jpg", ".jpeg", ".webp", ".pdf", ".txt", ".md", ".json"],
  signedUrlTtlSeconds: 300,
  tempTtlSeconds: 24 * 60 * 60,
};

export function createDefaultCentralConfig(): CentralPlatformConfigV2 {
  // Env vars alone do not mean a live FCM sender adapter is implemented or wired.
  const fcmConfigured = false;
  const rewardSecretSet = Boolean((process.env.REWARD_SIGNING_SECRET || "").trim());
  const defaultModel = (process.env.DEFAULT_MODEL || "llama-3.3-70b-versatile").trim();
  const fallbackModel = (process.env.FALLBACK_MODEL || "gemini-2.5-flash").trim();
  const maintenanceEnabled =
    (process.env.MAINTENANCE_MODE || "").trim().toLowerCase() === "true";
  const maintenanceMessage =
    (process.env.MAINTENANCE_MESSAGE || "").trim() ||
    "JARVIS AI is currently undergoing scheduled maintenance. Please try again shortly.";

  return {
    schemaVersion: 2,
    configVersion: "2.0.0",
    updatedAt: new Date().toISOString(),
    updatedByUid: null,
    identity: { ...DEFAULT_IDENTITY },
    featureFlags: {
      managedAiEnabled: true,
      personalByokEnabled: true,
      rewardedAdsEnabled: rewardSecretSet && process.env.REWARDED_ADS_ENABLED === "true",
      uploadsEnabled: true,
      notificationsEnabled: true,
      streamingEnabled: true,
      fallbackRoutingEnabled: true,
      announcementsEnabled: true,
    },
    maintenance: {
      enabled: maintenanceEnabled,
      message: maintenanceMessage,
    },
    appUpdate: {
      latestVersion: (process.env.LATEST_APP_VERSION || "").trim(),
      minSupportedVersion: (process.env.MIN_SUPPORTED_APP_VERSION || "").trim(),
      releaseNotes: (process.env.APP_RELEASE_NOTES || "").trim(),
      downloadUrl: "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest",
    },
    providers: {
      defaultProvider: "groq",
      fallbackOrder: ["groq", "gemini", "openrouter", "cloudflare"],
      limits: Object.fromEntries(
        Object.entries(DEFAULT_PROVIDER_LIMITS).map(([k, v]) => [k, { ...v }])
      ),
    },
    models: {
      defaultModel,
      fallbackModel,
      availability: DEFAULT_MODEL_AVAILABILITY.map((m) => ({ ...m })),
    },
    quotas: {
      user: { ...DEFAULT_USER_QUOTA_LIMITS },
      admin: { ...DEFAULT_ADMIN_QUOTA_LIMITS },
    },
    ads: {
      ...DEFAULT_ADS_CONFIG,
      enabled: rewardSecretSet && process.env.REWARDED_ADS_ENABLED === "true",
      providerMode:
        rewardSecretSet && process.env.REWARDED_ADS_ENABLED === "true"
          ? "ssv_hmac"
          : "disabled",
    },
    notifications: {
      enabled: true,
      fcmConfigured,
      categories: {
        announcements: true,
        appUpdates: true,
        quotaAlerts: true,
        rewardAlerts: true,
        systemAlerts: true,
      },
      maxDevicesPerUser: 10,
      historyRetentionCount: 100,
    },
    uploads: {
      ...DEFAULT_UPLOAD_POLICY,
      allowedMimeTypes: [...DEFAULT_UPLOAD_POLICY.allowedMimeTypes],
      allowedExtensions: [...DEFAULT_UPLOAD_POLICY.allowedExtensions],
    },
    retention: {
      chatHistoryDays: 30,
      documentsDays: 60,
      attachmentsDays: 30,
      generatedMediaDays: 30,
      minRetentionDays: 30,
      maxRetentionDays: 90,
    },
    storage: {
      cloudMetadataEnabled: true,
      binaryStorageMode: "local_only",
      syncEnabled: true,
      syncIntervalMinutes: 15,
      syncBatchSize: 25,
      maxAttachmentSizeBytes: 10 * 1024 * 1024,
      maxDocumentMetadataCount: 200,
    },
    announcements: [],
  };
}

function clampInt(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(val)));
}

function clampText(val: unknown, fallback: string, maxLen: number): string {
  if (typeof val !== "string") return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

export function isSafeActionLink(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^jarvis:\/\/[a-z0-9/_-]{1,120}$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
      return parsed.toString().slice(0, 300);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function sanitizeSafeHttpsUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" && !parsed.username && !parsed.password
      ? parsed.toString().slice(0, 300)
      : fallback;
  } catch {
    return fallback;
  }
}

function sanitizeAnnouncements(raw: unknown): AnnouncementItem[] | null {
  if (!Array.isArray(raw)) return null;
  const out: AnnouncementItem[] = [];
  for (const item of raw.slice(0, 20)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = clampText(obj.id, "", 64).replace(/[^a-zA-Z0-9_-]/g, "");
    const title = clampText(obj.title, "", 120);
    const body = clampText(obj.body, "", 600);
    if (!id || !title || !body) continue;
    const severity =
      obj.severity === "warning" || obj.severity === "critical" ? obj.severity : "info";
    const actionDeepLink = isSafeActionLink(obj.actionDeepLink);
    out.push({
      id,
      title,
      body,
      severity,
      active: obj.active !== false,
      startsAt: typeof obj.startsAt === "string" ? obj.startsAt.slice(0, 40) : null,
      endsAt: typeof obj.endsAt === "string" ? obj.endsAt.slice(0, 40) : null,
      ...(typeof obj.actionLabel === "string" && obj.actionLabel.trim()
        ? { actionLabel: obj.actionLabel.trim().slice(0, 40) }
        : {}),
      ...(actionDeepLink ? { actionDeepLink } : {}),
    });
  }
  return out;
}

function sanitizeModelAvailability(raw: unknown): ModelAvailabilityEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ModelAvailabilityEntry[] = [];
  for (const item of raw.slice(0, 100)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const modelId = typeof obj.modelId === "string" ? obj.modelId.trim() : "";
    const providerId = typeof obj.providerId === "string" ? obj.providerId.trim().toLowerCase() : "";
    if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(modelId)) continue;
    if (!/^[a-z0-9_-]{1,40}$/.test(providerId)) continue;
    out.push({
      modelId,
      providerId,
      enabled: obj.enabled !== false,
      minTier: obj.minTier === "admin" ? "admin" : "user",
      ...(typeof obj.deprecated === "boolean" ? { deprecated: obj.deprecated } : {}),
      ...(typeof obj.replacementModelId === "string" &&
      /^[A-Za-z0-9._:/-]{1,128}$/.test(obj.replacementModelId.trim())
        ? { replacementModelId: obj.replacementModelId.trim() }
        : {}),
      ...(typeof obj.dailySoftCap === "number" && Number.isFinite(obj.dailySoftCap)
        ? { dailySoftCap: clampInt(obj.dailySoftCap, 100, 1, 100_000) }
        : {}),
      ...(typeof obj.notes === "string" ? { notes: obj.notes.trim().slice(0, 200) } : {}),
    });
  }
  return out;
}

function sanitizeQuotaPatch(
  raw: unknown,
  current: ManagedUsageLimitsConfig
): ManagedUsageLimitsConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...current };
  const o = raw as Record<string, unknown>;
  return {
    dailyRequests: clampInt(o.dailyRequests, current.dailyRequests, 1, 100_000),
    monthlyRequests: clampInt(
      o.monthlyRequests,
      current.monthlyRequests ?? 10_000,
      1,
      2_000_000
    ),
    perChatRequests: clampInt(o.perChatRequests, current.perChatRequests, 1, 50_000),
    maxInputChars: clampInt(o.maxInputChars, current.maxInputChars, 256, 250_000),
    maxOutputChars: clampInt(o.maxOutputChars, current.maxOutputChars, 256, 250_000),
    dailyTotalChars: clampInt(o.dailyTotalChars, current.dailyTotalChars, 1_000, 100_000_000),
    monthlyTotalChars: clampInt(
      o.monthlyTotalChars,
      current.monthlyTotalChars ?? 30_000_000,
      1_000,
      1_000_000_000
    ),
    cooldownMs: clampInt(o.cooldownMs, current.cooldownMs, 0, 60_000),
    requestsPerMinute: clampInt(o.requestsPerMinute, current.requestsPerMinute ?? 60, 1, 600),
    modelsRequestsPerMinute: clampInt(
      o.modelsRequestsPerMinute,
      current.modelsRequestsPerMinute ?? 30,
      1,
      300
    ),
    maxMessages: clampInt(o.maxMessages, current.maxMessages ?? 120, 1, 500),
    maxCompletionTokens: clampInt(
      o.maxCompletionTokens,
      current.maxCompletionTokens ?? 8_192,
      128,
      32_768
    ),
  };
}

/**
 * Server-authoritative versioned configuration store for Milestone 2.
 * Uses strict schema validation & clamping; remote config can never weaken
 * security restrictions (e.g., auth checks, UID isolation, upload magic bytes).
 */
export class CentralConfigStore {
  private config: CentralPlatformConfigV2;
  private versionCounter = 0;
  private readonly configRepo?: ConfigRepository;
  private fcmAdapterConfigured = false;

  constructor(
    initial?: CentralPlatformConfigV2,
    options?: { configRepo?: ConfigRepository; fcmAdapterConfigured?: boolean }
  ) {
    this.config = initial ? structuredClone(initial) : createDefaultCentralConfig();
    this.configRepo = options?.configRepo;
    this.fcmAdapterConfigured = Boolean(options?.fcmAdapterConfigured);
  }

  /**
   * Authoritatively reflects whether a live push dispatch adapter is wired and ready.
   * Prevents advertising FCM availability solely from environment variables or stale DB docs.
   */
  setFcmDispatchAvailable(available: boolean): void {
    this.fcmAdapterConfigured = Boolean(available);
    this.config.notifications.fcmConfigured = this.fcmAdapterConfigured;
  }

  async hydrateFromRepository(): Promise<boolean> {
    if (!this.configRepo) return false;
    const loaded = await this.configRepo.load();
    if (!loaded || loaded.schemaVersion !== 2) return false;
    this.config = structuredClone(loaded);
    const match = loaded.configVersion.match(/^2\.0\.(\d+)$/);
    if (match) {
      this.versionCounter = Math.max(this.versionCounter, Number(match[1]) || 0);
    }
    return true;
  }

  async applyAdminPatchAsync(
    patch: Record<string, unknown>,
    actorUid: string
  ): Promise<{ ok: true; config: CentralPlatformConfigV2 } | { ok: false; error: string }> {
    const result = this.applyAdminPatch(patch, actorUid);
    if (!result.ok) return result;
    if (this.configRepo) {
      await this.configRepo.save(result.config);
    }
    return result;
  }

  getConfig(): CentralPlatformConfigV2 {
    return structuredClone(this.config);
  }

  getPublicPayload(options: { isAdmin?: boolean } = {}): PublicPlatformConfigV2Response {
    const c = this.config;
    const isAdmin = Boolean(options.isAdmin);
    const enabledProviders = Object.entries(c.providers.limits)
      .filter(([, policy]) => policy.enabled)
      .map(([id]) => id);

    const nowMs = Date.now();
    const activeAnnouncements = c.featureFlags.announcementsEnabled
      ? c.announcements.filter((a) => {
          if (!a.active) return false;
          if (a.startsAt) {
            const startMs = Date.parse(a.startsAt);
            if (!Number.isFinite(startMs) || startMs > nowMs) return false;
          }
          if (a.endsAt) {
            const endMs = Date.parse(a.endsAt);
            if (!Number.isFinite(endMs) || endMs < nowMs) return false;
          }
          return true;
        })
      : [];

    const visibleModels = isAdmin
      ? c.models.availability
      : c.models.availability.filter((m) => m.minTier !== "admin");

    return {
      schemaVersion: 2,
      configVersion: c.configVersion,
      updatedAt: c.updatedAt,
      identity: { ...c.identity },
      featureFlags: { ...c.featureFlags },
      maintenance: { ...c.maintenance },
      appUpdate: { ...c.appUpdate },
      providers: {
        defaultProvider: c.providers.defaultProvider,
        fallbackOrder: [...c.providers.fallbackOrder],
        enabledProviders,
      },
      models: {
        defaultModel: c.models.defaultModel,
        fallbackModel: c.models.fallbackModel,
        availability: visibleModels.map((m) => ({ ...m })),
      },
      quotas: {
        user: { ...c.quotas.user },
        ...(isAdmin ? { admin: { ...c.quotas.admin } } : {}),
      },
      ads: { ...c.ads },
      notifications: {
        enabled: c.notifications.enabled,
        fcmAvailable: this.fcmAdapterConfigured,
        categories: { ...c.notifications.categories },
        maxDevicesPerUser: c.notifications.maxDevicesPerUser,
        historyRetentionCount: c.notifications.historyRetentionCount,
      },
      uploads: {
        ...c.uploads,
        allowedMimeTypes: [...c.uploads.allowedMimeTypes],
        allowedExtensions: [...c.uploads.allowedExtensions],
      },
      retention: { ...c.retention },
      storage: { ...c.storage },
      announcements: activeAnnouncements,
      isAdmin,
      upstreamNotice:
        "Usage quotas are configurable early-launch allowances. Actual throughput remains subject to upstream AI provider rate limits and free-tier restrictions.",
    };
  }

  /**
   * Validates and applies a partial config update from a verified administrator.
   * Rejects dangerous/invalid shapes and automatically bumps configVersion.
   */
  applyAdminPatch(
    patch: Record<string, unknown>,
    actorUid: string
  ): { ok: true; config: CentralPlatformConfigV2 } | { ok: false; error: string } {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return { ok: false, error: "Config patch must be a JSON object." };
    }

    const next = structuredClone(this.config);

    if (patch.featureFlags && typeof patch.featureFlags === "object" && !Array.isArray(patch.featureFlags)) {
      const ff = patch.featureFlags as Record<string, unknown>;
      const keys: Array<keyof FeatureFlagsConfig> = [
        "managedAiEnabled",
        "personalByokEnabled",
        "rewardedAdsEnabled",
        "uploadsEnabled",
        "notificationsEnabled",
        "streamingEnabled",
        "fallbackRoutingEnabled",
        "announcementsEnabled",
      ];
      for (const k of keys) {
        if (typeof ff[k] === "boolean") {
          next.featureFlags[k] = ff[k];
        }
      }
    }

    if (patch.maintenance && typeof patch.maintenance === "object" && !Array.isArray(patch.maintenance)) {
      const mt = patch.maintenance as Record<string, unknown>;
      next.maintenance = {
        enabled: typeof mt.enabled === "boolean" ? mt.enabled : next.maintenance.enabled,
        message: clampText(mt.message, next.maintenance.message, 300),
      } satisfies MaintenanceConfig;
    }

    if (patch.appUpdate && typeof patch.appUpdate === "object" && !Array.isArray(patch.appUpdate)) {
      const up = patch.appUpdate as Record<string, unknown>;
      const semverPattern = /^[vV]?\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]{1,20})?$/;
      const sanitizeVersion = (raw: unknown, fallback: string): string => {
        if (typeof raw !== "string") return fallback;
        const trimmed = raw.trim().slice(0, 32);
        if (!trimmed) return "";
        return semverPattern.test(trimmed) ? trimmed : fallback;
      };
      next.appUpdate = {
        latestVersion: sanitizeVersion(up.latestVersion, next.appUpdate.latestVersion),
        minSupportedVersion: sanitizeVersion(
          up.minSupportedVersion,
          next.appUpdate.minSupportedVersion
        ),
        releaseNotes:
          typeof up.releaseNotes === "string"
            ? up.releaseNotes.trim().slice(0, 600)
            : next.appUpdate.releaseNotes,
        downloadUrl: sanitizeSafeHttpsUrl(up.downloadUrl, next.appUpdate.downloadUrl),
      } satisfies AppUpdateInfoConfig;
    }

    if (patch.providers && typeof patch.providers === "object" && !Array.isArray(patch.providers)) {
      const pr = patch.providers as Record<string, unknown>;
      if (typeof pr.defaultProvider === "string" && /^[a-z0-9_-]{1,40}$/i.test(pr.defaultProvider.trim())) {
        next.providers.defaultProvider = pr.defaultProvider.trim().toLowerCase();
      }
      if (Array.isArray(pr.fallbackOrder)) {
        const cleaned = pr.fallbackOrder
          .filter((x): x is string => typeof x === "string" && /^[a-z0-9_-]{1,40}$/i.test(x.trim()))
          .map((x) => x.trim().toLowerCase())
          .slice(0, 12);
        if (cleaned.length > 0) next.providers.fallbackOrder = cleaned;
      }
      if (pr.limits && typeof pr.limits === "object" && !Array.isArray(pr.limits)) {
        const forbiddenKeys = new Set(["__proto__", "constructor", "prototype"]);
        for (const [id, rawLimit] of Object.entries(pr.limits as Record<string, unknown>)) {
          const normalizedId = id.toLowerCase();
          if (forbiddenKeys.has(normalizedId) || !/^[a-z0-9_-]{1,40}$/.test(normalizedId)) {
            continue;
          }
          if (!rawLimit || typeof rawLimit !== "object" || Array.isArray(rawLimit)) continue;
          const lim = rawLimit as Record<string, unknown>;
          const existing = Object.prototype.hasOwnProperty.call(next.providers.limits, normalizedId)
            ? next.providers.limits[normalizedId]
            : {
                enabled: true,
                requestsPerMinute: 30,
                dailyRequestsSoftCap: 1_000,
                maxCompletionTokens: 8_192,
                notes: "Subject to upstream provider rate limits.",
              };
          next.providers.limits[normalizedId] = {
            enabled: typeof lim.enabled === "boolean" ? lim.enabled : existing.enabled,
            requestsPerMinute: clampInt(lim.requestsPerMinute, existing.requestsPerMinute, 1, 600),
            dailyRequestsSoftCap: clampInt(
              lim.dailyRequestsSoftCap,
              existing.dailyRequestsSoftCap,
              1,
              1_000_000
            ),
            maxCompletionTokens: clampInt(
              lim.maxCompletionTokens,
              existing.maxCompletionTokens,
              128,
              32_768
            ),
            notes: clampText(lim.notes, existing.notes, 200),
          };
        }
      }
    }

    if (patch.models && typeof patch.models === "object" && !Array.isArray(patch.models)) {
      const m = patch.models as Record<string, unknown>;
      if (typeof m.defaultModel === "string" && /^[A-Za-z0-9._:/-]{1,128}$/.test(m.defaultModel.trim())) {
        next.models.defaultModel = m.defaultModel.trim();
      }
      if (typeof m.fallbackModel === "string" && /^[A-Za-z0-9._:/-]{1,128}$/.test(m.fallbackModel.trim())) {
        next.models.fallbackModel = m.fallbackModel.trim();
      }
      if (m.availability !== undefined) {
        const sanitized = sanitizeModelAvailability(m.availability);
        if (!sanitized) return { ok: false, error: "models.availability must be an array." };
        next.models.availability = sanitized;
      }
    }

    if (patch.quotas && typeof patch.quotas === "object" && !Array.isArray(patch.quotas)) {
      const q = patch.quotas as Record<string, unknown>;
      if (q.user) next.quotas.user = sanitizeQuotaPatch(q.user, next.quotas.user);
      if (q.admin) next.quotas.admin = sanitizeQuotaPatch(q.admin, next.quotas.admin);
    }

    if (patch.ads && typeof patch.ads === "object" && !Array.isArray(patch.ads)) {
      const ads = patch.ads as Record<string, unknown>;
      if (
        ads.providerMode === "disabled" ||
        ads.providerMode === "ssv_hmac" ||
        ads.providerMode === "admob_ssv_contract" ||
        ads.providerMode === "adsense_policy_blocked"
      ) {
        next.ads.providerMode = ads.providerMode;
      }
      if (typeof ads.enabled === "boolean") {
        // Security invariant: never allow enabling rewarded ads unless a live server-verifiable adapter is implemented.
        if (
          ads.enabled &&
          (next.ads.providerMode === "adsense_policy_blocked" ||
            next.ads.providerMode === "disabled" ||
            next.ads.providerMode === "admob_ssv_contract")
        ) {
          return {
            ok: false,
            error:
              "Cannot enable rewarded ads with providerMode=" +
              next.ads.providerMode +
              ". No live AdMob SSV verifier is implemented yet; advertising must remain disabled until server-side verification is ready.",
          };
        }
        next.ads.enabled = ads.enabled;
      } else if (
        next.ads.providerMode === "adsense_policy_blocked" ||
        next.ads.providerMode === "disabled" ||
        next.ads.providerMode === "admob_ssv_contract"
      ) {
        // Security invariant: switching into a disabled, blocked, or unimplemented mode automatically disables ads.
        next.ads.enabled = false;
      }
      next.ads.rewardRequestsPerCompletion = clampInt(
        ads.rewardRequestsPerCompletion,
        next.ads.rewardRequestsPerCompletion,
        1,
        100
      );
      next.ads.maxRewardsPerDay = clampInt(ads.maxRewardsPerDay, next.ads.maxRewardsPerDay, 1, 50);
      next.ads.sessionTtlSeconds = clampInt(
        ads.sessionTtlSeconds,
        next.ads.sessionTtlSeconds,
        60,
        1800
      );
      next.ads.cooldownSeconds = clampInt(ads.cooldownSeconds, next.ads.cooldownSeconds, 0, 3600);
    }

    if (patch.notifications && typeof patch.notifications === "object" && !Array.isArray(patch.notifications)) {
      const nt = patch.notifications as Record<string, unknown>;
      const cats =
        nt.categories && typeof nt.categories === "object" && !Array.isArray(nt.categories)
          ? (nt.categories as Record<string, unknown>)
          : {};
      next.notifications = {
        ...next.notifications,
        enabled: typeof nt.enabled === "boolean" ? nt.enabled : next.notifications.enabled,
        categories: {
          announcements:
            typeof cats.announcements === "boolean"
              ? cats.announcements
              : next.notifications.categories.announcements,
          appUpdates:
            typeof cats.appUpdates === "boolean"
              ? cats.appUpdates
              : next.notifications.categories.appUpdates,
          quotaAlerts:
            typeof cats.quotaAlerts === "boolean"
              ? cats.quotaAlerts
              : next.notifications.categories.quotaAlerts,
          rewardAlerts:
            typeof cats.rewardAlerts === "boolean"
              ? cats.rewardAlerts
              : next.notifications.categories.rewardAlerts,
          systemAlerts:
            typeof cats.systemAlerts === "boolean"
              ? cats.systemAlerts
              : next.notifications.categories.systemAlerts,
        },
        maxDevicesPerUser: clampInt(
          nt.maxDevicesPerUser,
          next.notifications.maxDevicesPerUser,
          1,
          25
        ),
        historyRetentionCount: clampInt(
          nt.historyRetentionCount,
          next.notifications.historyRetentionCount,
          10,
          500
        ),
      } satisfies NotificationChannelConfig;
    }

    if (patch.uploads && typeof patch.uploads === "object" && !Array.isArray(patch.uploads)) {
      const up = patch.uploads as Record<string, unknown>;
      next.uploads = {
        ...next.uploads,
        enabled: typeof up.enabled === "boolean" ? up.enabled : next.uploads.enabled,
        maxFileSizeBytes: clampInt(
          up.maxFileSizeBytes,
          next.uploads.maxFileSizeBytes,
          64 * 1024,
          25 * 1024 * 1024
        ),
        maxUserStorageBytes: clampInt(
          up.maxUserStorageBytes,
          next.uploads.maxUserStorageBytes,
          1 * 1024 * 1024,
          500 * 1024 * 1024
        ),
        maxFilesPerUser: clampInt(up.maxFilesPerUser, next.uploads.maxFilesPerUser, 5, 1_000),
        signedUrlTtlSeconds: clampInt(
          up.signedUrlTtlSeconds,
          next.uploads.signedUrlTtlSeconds,
          30,
          3_600
        ),
        tempTtlSeconds: clampInt(up.tempTtlSeconds, next.uploads.tempTtlSeconds, 300, 7 * 86_400),
      };
    }

    if (patch.retention && typeof patch.retention === "object" && !Array.isArray(patch.retention)) {
      const r = patch.retention as Record<string, unknown>;
      next.retention = {
        chatHistoryDays: clampInt(r.chatHistoryDays, next.retention.chatHistoryDays, 7, 90),
        documentsDays: clampInt(r.documentsDays, next.retention.documentsDays, 30, 90),
        attachmentsDays: clampInt(r.attachmentsDays, next.retention.attachmentsDays, 30, 90),
        generatedMediaDays: clampInt(r.generatedMediaDays, next.retention.generatedMediaDays, 30, 90),
        minRetentionDays: 30,
        maxRetentionDays: 90,
      } satisfies RetentionPolicyConfig;
    }

    if (patch.storage && typeof patch.storage === "object" && !Array.isArray(patch.storage)) {
      const s = patch.storage as Record<string, unknown>;
      next.storage = {
        cloudMetadataEnabled:
          typeof s.cloudMetadataEnabled === "boolean"
            ? s.cloudMetadataEnabled
            : next.storage.cloudMetadataEnabled,
        binaryStorageMode: "local_only",
        syncEnabled: typeof s.syncEnabled === "boolean" ? s.syncEnabled : next.storage.syncEnabled,
        syncIntervalMinutes: clampInt(
          s.syncIntervalMinutes,
          next.storage.syncIntervalMinutes,
          5,
          120
        ),
        syncBatchSize: clampInt(s.syncBatchSize, next.storage.syncBatchSize, 5, 50),
        maxAttachmentSizeBytes: clampInt(
          s.maxAttachmentSizeBytes,
          next.storage.maxAttachmentSizeBytes,
          256 * 1024,
          25 * 1024 * 1024
        ),
        maxDocumentMetadataCount: clampInt(
          s.maxDocumentMetadataCount,
          next.storage.maxDocumentMetadataCount,
          10,
          1_000
        ),
      } satisfies CloudStoragePolicyConfig;
    }

    if (patch.announcements !== undefined) {
      const parsed = sanitizeAnnouncements(patch.announcements);
      if (!parsed) return { ok: false, error: "announcements must be an array." };
      next.announcements = parsed;
    }

    this.versionCounter += 1;
    next.configVersion = `2.0.${this.versionCounter}`;
    next.updatedAt = new Date().toISOString();
    next.updatedByUid = actorUid;
    this.config = next;
    return { ok: true, config: this.getConfig() };
  }

  isModelAvailable(
    modelId: string,
    providerId: string,
    tier: "user" | "admin"
  ): { allowed: boolean; reason?: string; replacementModelId?: string } {
    const providerPolicy = this.config.providers.limits[providerId.toLowerCase()];
    if (providerPolicy && !providerPolicy.enabled) {
      return {
        allowed: false,
        reason: `Provider "${providerId}" is currently disabled by platform configuration.`,
      };
    }
    const entry = this.config.models.availability.find(
      (m) =>
        m.modelId.toLowerCase() === modelId.toLowerCase() &&
        m.providerId.toLowerCase() === providerId.toLowerCase()
    );
    if (!entry) {
      return { allowed: true };
    }
    if (!entry.enabled) {
      return {
        allowed: false,
        reason: `Model "${modelId}" is currently unavailable.`,
        replacementModelId: entry.replacementModelId,
      };
    }
    if (entry.minTier === "admin" && tier !== "admin") {
      return {
        allowed: false,
        reason: `Model "${modelId}" requires administrator access.`,
      };
    }
    return { allowed: true };
  }
}

export const sharedCentralConfigStore = new CentralConfigStore();
