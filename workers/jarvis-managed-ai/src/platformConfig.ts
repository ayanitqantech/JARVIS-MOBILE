import type { VerifiedFirebaseToken } from "./firebaseJwt";

/**
 * Centralized, non-secret backend configuration for JARVIS Managed AI.
 * Self-contained inside the Cloudflare Worker package so `wrangler deploy`
 * bundles cleanly with zero external dependencies or paid KV bindings.
 *
 * Never put API keys, secrets, or private credentials in this module.
 * All secrets remain exclusively in Cloudflare Worker Secrets (e.g., GROQ_API_KEY).
 */

export interface OfficialCompanyIdentity {
  creator: string;
  founderAndCeo: string;
  company: string;
  product: string;
  project: string;
  attribution: string;
}

export interface ManagedQuotaTierConfig {
  dailyRequests: number;
  monthlyRequests: number;
  perChatRequests: number;
  maxInputChars: number;
  maxOutputChars: number;
  dailyTotalChars: number;
  monthlyTotalChars: number;
  cooldownMs: number;
  requestsPerMinute: number;
  modelsRequestsPerMinute: number;
  maxMessages: number;
  maxCompletionTokens: number;
}

export interface ProviderLimitPolicy {
  enabled: boolean;
  requestsPerMinute: number;
  dailyRequestsSoftCap: number;
  maxCompletionTokens: number;
  notes: string;
}

export interface MaintenanceConfig {
  enabled: boolean;
  message: string;
}

export interface AppUpdateInfoConfig {
  latestVersion: string;
  minSupportedVersion: string;
  releaseNotes: string;
  downloadUrl: string;
}

export interface RetentionPolicyConfig {
  chatHistoryDays: number;
  documentsDays: number;
  attachmentsDays: number;
  generatedMediaDays: number;
  minRetentionDays: number;
  maxRetentionDays: number;
}

export interface CloudStoragePolicyConfig {
  cloudMetadataEnabled: boolean;
  binaryStorageMode: "local_only";
  syncEnabled: boolean;
  syncIntervalMinutes: number;
  syncBatchSize: number;
  maxAttachmentSizeBytes: number;
  maxDocumentMetadataCount: number;
}

export interface WorkerPlatformConfigEnv {
  ADMIN_UIDS?: string;
  /** @deprecated Ignored: email-only admin authorization is disabled in favor of verified UID checks. */
  ADMIN_EMAILS?: string;
  COMPANY_IDENTITY_JSON?: string;
  MANAGED_USER_QUOTAS_JSON?: string;
  MANAGED_ADMIN_QUOTAS_JSON?: string;
  PROVIDER_LIMITS_JSON?: string;
  RETENTION_POLICY_JSON?: string;
  STORAGE_POLICY_JSON?: string;
  DEFAULT_MODEL?: string;
  FALLBACK_MODEL?: string;
  MAINTENANCE_MODE?: string;
  MAINTENANCE_MESSAGE?: string;
  APP_UPDATE_JSON?: string;
  PUBLIC_CONFIG_JSON?: string;
  /** Optional JSON overriding centralized search plan configs (`free`, `pro`, `premium`, `custom`). */
  SEARCH_PLANS_JSON?: string;
  /** Optional quick overrides for active Free plan logical search limits (no code changes needed). */
  SEARCH_QUOTA_FREE_DAILY?: string;
  SEARCH_QUOTA_FREE_MONTHLY?: string;
  /** Optional comma-separated UID:plan overrides (e.g. `uid1:pro,uid2:premium`). Server-side only. */
  SEARCH_USER_PLANS?: string;
}

export type SearchPlanId = "free" | "pro" | "premium" | "custom";

export interface SearchPlanConfig {
  id: SearchPlanId;
  label: string;
  active: boolean;
  dailyLimit: number;
  monthlyLimit: number;
  maxResults: number;
  priorityLevel: "standard" | "elevated" | "high";
  allowedProviders: string[];
  requestsPerMinute: number;
}

export interface ResolvedWorkerPlatformConfig {
  schemaVersion: 1;
  identity: OfficialCompanyIdentity;
  providers: {
    defaultProvider: string;
    fallbackOrder: string[];
    limits: Record<string, ProviderLimitPolicy>;
  };
  models: {
    defaultModel: string;
    fallbackModel: string;
  };
  quotas: {
    user: ManagedQuotaTierConfig;
    admin: ManagedQuotaTierConfig;
  };
  retention: RetentionPolicyConfig;
  storage: CloudStoragePolicyConfig;
  maintenance: MaintenanceConfig;
  appUpdate: AppUpdateInfoConfig;
  searchPlans: Record<SearchPlanId, SearchPlanConfig>;
  searchUserPlanOverrides: Map<string, SearchPlanId>;
  adminUids: Set<string>;
  /** @deprecated Always empty; email-only admin authorization is disabled. */
  adminEmails: Set<string>;
  updatedAt: string | null;
}

export const OFFICIAL_OWNER_UID = "sm5n8s1P24Q33sosr2tLVR0fEVv2";
export const OFFICIAL_OWNER_EMAIL = "ajmainadil2000@gmail.com";

export const OFFICIAL_IDENTITY_MARKER = "[JARVIS_OFFICIAL_IDENTITY]";

export const DEFAULT_COMPANY_IDENTITY: OfficialCompanyIdentity = {
  creator: "Ajmain Adil",
  founderAndCeo: "Ajmain Adil",
  company: "Ayan Itqan Tech",
  product: "JARVIS AI",
  project: "JARVIS Mobile",
  attribution: "Developed by Ayan Itqan Tech",
};

/**
 * Early-launch user quota defaults.
 * Substantially expanded compared to initial restrictive caps (60/day, 25/chat, 4k input)
 * while retaining anti-abuse safeguards and respecting real upstream provider limits.
 */
export const DEFAULT_USER_QUOTAS: ManagedQuotaTierConfig = {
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

/**
 * Separate higher quota tier for verified administrators.
 * Still bounded to respect actual upstream provider limits and prevent runaway loops.
 */
export const DEFAULT_ADMIN_QUOTAS: ManagedQuotaTierConfig = {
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

/**
 * Provider-specific soft policies reflecting real-world free-tier / upstream limits.
 * Never claim unlimited API usage when upstream providers enforce their own rate caps.
 */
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
  openai: {
    enabled: true,
    requestsPerMinute: 60,
    dailyRequestsSoftCap: 2_000,
    maxCompletionTokens: 8_192,
    notes: "Subject to OpenAI organization tier rate limits.",
  },
  anthropic: {
    enabled: true,
    requestsPerMinute: 50,
    dailyRequestsSoftCap: 2_000,
    maxCompletionTokens: 8_192,
    notes: "Subject to Anthropic workspace tier rate limits.",
  },
};

export const DEFAULT_RETENTION_POLICY: RetentionPolicyConfig = {
  chatHistoryDays: 30,
  documentsDays: 60,
  attachmentsDays: 30,
  generatedMediaDays: 30,
  minRetentionDays: 30,
  maxRetentionDays: 90,
};

export const DEFAULT_CLOUD_STORAGE_POLICY: CloudStoragePolicyConfig = {
  cloudMetadataEnabled: true,
  binaryStorageMode: "local_only",
  syncEnabled: true,
  syncIntervalMinutes: 15,
  syncBatchSize: 25,
  maxAttachmentSizeBytes: 10 * 1024 * 1024,
  maxDocumentMetadataCount: 200,
};

export const DEFAULT_APP_UPDATE_INFO: AppUpdateInfoConfig = {
  latestVersion: "",
  minSupportedVersion: "",
  releaseNotes: "",
  downloadUrl: "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest",
};

export const DEFAULT_SEARCH_PLANS: Record<SearchPlanId, SearchPlanConfig> = {
  free: {
    id: "free",
    label: "Free Plan",
    active: true,
    dailyLimit: 10,
    monthlyLimit: 200,
    maxResults: 5,
    priorityLevel: "standard",
    allowedProviders: ["firecrawl", "wikimedia", "duckduckgo_instant", "custom_searxng"],
    requestsPerMinute: 10,
  },
  pro: {
    id: "pro",
    label: "Pro Plan (Planned)",
    active: false,
    dailyLimit: 100,
    monthlyLimit: 2_000,
    maxResults: 8,
    priorityLevel: "elevated",
    allowedProviders: ["firecrawl", "tavily", "wikimedia", "duckduckgo_instant", "custom_searxng"],
    requestsPerMinute: 30,
  },
  premium: {
    id: "premium",
    label: "Premium Plan (Planned)",
    active: false,
    dailyLimit: 500,
    monthlyLimit: 10_000,
    maxResults: 10,
    priorityLevel: "high",
    allowedProviders: ["firecrawl", "tavily", "exa", "wikimedia", "duckduckgo_instant", "custom_searxng"],
    requestsPerMinute: 60,
  },
  custom: {
    id: "custom",
    label: "Custom Plan",
    active: false,
    dailyLimit: 50,
    monthlyLimit: 1_000,
    maxResults: 10,
    priorityLevel: "elevated",
    allowedProviders: ["firecrawl", "tavily", "exa", "wikimedia", "duckduckgo_instant", "custom_searxng"],
    requestsPerMinute: 30,
  },
};

function parsePositiveIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

function parseSearchPlans(env: WorkerPlatformConfigEnv): Record<SearchPlanId, SearchPlanConfig> {
  const result: Record<SearchPlanId, SearchPlanConfig> = {
    free: { ...DEFAULT_SEARCH_PLANS.free, allowedProviders: [...DEFAULT_SEARCH_PLANS.free.allowedProviders] },
    pro: { ...DEFAULT_SEARCH_PLANS.pro, allowedProviders: [...DEFAULT_SEARCH_PLANS.pro.allowedProviders] },
    premium: { ...DEFAULT_SEARCH_PLANS.premium, allowedProviders: [...DEFAULT_SEARCH_PLANS.premium.allowedProviders] },
    custom: { ...DEFAULT_SEARCH_PLANS.custom, allowedProviders: [...DEFAULT_SEARCH_PLANS.custom.allowedProviders] },
  };
  const override = safeJsonParseObject(env.SEARCH_PLANS_JSON);
  if (override) {
    for (const planId of ["free", "pro", "premium", "custom"] as const) {
      const entry = override[planId];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const obj = entry as Record<string, unknown>;
      const base = result[planId];
      result[planId] = {
        id: planId,
        label: clampText(obj.label, base.label, 64),
        active: typeof obj.active === "boolean" ? obj.active : base.active,
        dailyLimit: clampInt(obj.dailyLimit, base.dailyLimit, 0, 100_000),
        monthlyLimit: clampInt(obj.monthlyLimit, base.monthlyLimit, 0, 1_000_000),
        maxResults: clampInt(obj.maxResults, base.maxResults, 1, 10),
        priorityLevel:
          obj.priorityLevel === "high" || obj.priorityLevel === "elevated" || obj.priorityLevel === "standard"
            ? obj.priorityLevel
            : base.priorityLevel,
        allowedProviders: Array.isArray(obj.allowedProviders)
          ? obj.allowedProviders
              .filter((p): p is string => typeof p === "string" && /^[a-z0-9_-]{1,40}$/i.test(p))
              .slice(0, 10)
          : base.allowedProviders,
        requestsPerMinute: clampInt(obj.requestsPerMinute, base.requestsPerMinute, 1, 300),
      };
    }
  }
  // Convenient scalar env overrides for the active Free plan
  result.free.dailyLimit = parsePositiveIntEnv(
    env.SEARCH_QUOTA_FREE_DAILY,
    result.free.dailyLimit,
    0,
    100_000
  );
  result.free.monthlyLimit = parsePositiveIntEnv(
    env.SEARCH_QUOTA_FREE_MONTHLY,
    result.free.monthlyLimit,
    0,
    1_000_000
  );
  return result;
}

function parseSearchUserPlanOverrides(raw?: string): Map<string, SearchPlanId> {
  const map = new Map<string, SearchPlanId>();
  if (!raw || !raw.trim()) return map;
  for (const part of raw.split(",")) {
    const [uidRaw, planRaw] = part.split(":");
    const uid = (uidRaw || "").trim();
    const plan = (planRaw || "").trim().toLowerCase();
    if (!uid) continue;
    if (plan === "free" || plan === "pro" || plan === "premium" || plan === "custom") {
      map.set(uid, plan);
    }
  }
  return map;
}

export function resolveCallerSearchPlan(
  caller: VerifiedFirebaseToken,
  config: ResolvedWorkerPlatformConfig
): SearchPlanConfig {
  const overrideId = config.searchUserPlanOverrides.get(caller.uid);
  if (overrideId) {
    return config.searchPlans[overrideId];
  }
  return config.searchPlans.free;
}

const SAFE_MODEL_ID_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;

function safeJsonParseObject(raw?: string): Record<string, unknown> | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function clampText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

function clampOptionalText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== "string") return fallback;
  return raw.trim().slice(0, maxLen);
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

function parseIdentity(
  raw: Record<string, unknown> | null,
  base: OfficialCompanyIdentity
): OfficialCompanyIdentity {
  if (!raw) return base;
  const creator = clampText(raw.creator, base.creator, 120);
  const founderAndCeo = clampText(raw.founderAndCeo, base.founderAndCeo, 120);
  const company = clampText(raw.company, base.company, 120);
  const product = clampText(raw.product, base.product, 120);
  const project = clampText(raw.project, base.project, 120);
  const attribution = clampText(raw.attribution, `Developed by ${company}`, 160);
  return { creator, founderAndCeo, company, product, project, attribution };
}

function parseQuotaTier(
  raw: Record<string, unknown> | null,
  base: ManagedQuotaTierConfig
): ManagedQuotaTierConfig {
  if (!raw) return { ...base };
  return {
    dailyRequests: clampInt(raw.dailyRequests, base.dailyRequests, 1, 100_000),
    monthlyRequests: clampInt(raw.monthlyRequests, base.monthlyRequests, 1, 2_000_000),
    perChatRequests: clampInt(raw.perChatRequests, base.perChatRequests, 1, 50_000),
    maxInputChars: clampInt(raw.maxInputChars, base.maxInputChars, 256, 250_000),
    maxOutputChars: clampInt(raw.maxOutputChars, base.maxOutputChars, 256, 250_000),
    dailyTotalChars: clampInt(raw.dailyTotalChars, base.dailyTotalChars, 1_000, 100_000_000),
    monthlyTotalChars: clampInt(raw.monthlyTotalChars, base.monthlyTotalChars, 1_000, 1_000_000_000),
    cooldownMs: clampInt(raw.cooldownMs, base.cooldownMs, 0, 60_000),
    requestsPerMinute: clampInt(raw.requestsPerMinute, base.requestsPerMinute, 1, 600),
    modelsRequestsPerMinute: clampInt(raw.modelsRequestsPerMinute, base.modelsRequestsPerMinute, 1, 300),
    maxMessages: clampInt(raw.maxMessages, base.maxMessages, 1, 500),
    maxCompletionTokens: clampInt(raw.maxCompletionTokens, base.maxCompletionTokens, 128, 32_768),
  };
}

function parseProviderLimits(
  raw: Record<string, unknown> | null,
  base: Record<string, ProviderLimitPolicy>
): Record<string, ProviderLimitPolicy> {
  const result: Record<string, ProviderLimitPolicy> = {};
  for (const [k, v] of Object.entries(base)) {
    result[k] = { ...v };
  }
  if (!raw) return result;
  for (const [providerId, entry] of Object.entries(raw)) {
    if (!/^[a-z0-9_-]{1,40}$/i.test(providerId)) continue;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const existing = result[providerId] || {
      enabled: true,
      requestsPerMinute: 30,
      dailyRequestsSoftCap: 1_000,
      maxCompletionTokens: 8_192,
      notes: "Subject to upstream provider rate limits.",
    };
    result[providerId] = {
      enabled: typeof obj.enabled === "boolean" ? obj.enabled : existing.enabled,
      requestsPerMinute: clampInt(obj.requestsPerMinute, existing.requestsPerMinute, 1, 600),
      dailyRequestsSoftCap: clampInt(obj.dailyRequestsSoftCap, existing.dailyRequestsSoftCap, 1, 1_000_000),
      maxCompletionTokens: clampInt(obj.maxCompletionTokens, existing.maxCompletionTokens, 128, 32_768),
      notes: clampText(obj.notes, existing.notes, 200),
    };
  }
  return result;
}

function parseBooleanFlag(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
  }
  return fallback;
}

function parseSafeHttpsUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== "string" || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === "https:") return parsed.toString();
    return fallback;
  } catch {
    return fallback;
  }
}

function parseCsvSet(raw?: string, lowerCase = false): Set<string> {
  const out = new Set<string>();
  for (const part of (raw || "").split(",")) {
    const cleaned = part.trim();
    if (!cleaned) continue;
    out.add(lowerCase ? cleaned.toLowerCase() : cleaned);
  }
  return out;
}

function sanitizeModelId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  return SAFE_MODEL_ID_PATTERN.test(trimmed) ? trimmed : "";
}

export function resolveWorkerPlatformConfig(
  env: WorkerPlatformConfigEnv
): ResolvedWorkerPlatformConfig {
  const bundle = safeJsonParseObject(env.PUBLIC_CONFIG_JSON);
  const bundleIdentity =
    bundle?.identity && typeof bundle.identity === "object" && !Array.isArray(bundle.identity)
      ? (bundle.identity as Record<string, unknown>)
      : null;
  const bundleQuotas =
    bundle?.quotas && typeof bundle.quotas === "object" && !Array.isArray(bundle.quotas)
      ? (bundle.quotas as Record<string, unknown>)
      : null;
  const bundleUserQuotas =
    bundleQuotas?.user && typeof bundleQuotas.user === "object" && !Array.isArray(bundleQuotas.user)
      ? (bundleQuotas.user as Record<string, unknown>)
      : null;
  const bundleAdminQuotas =
    bundleQuotas?.admin && typeof bundleQuotas.admin === "object" && !Array.isArray(bundleQuotas.admin)
      ? (bundleQuotas.admin as Record<string, unknown>)
      : null;
  const bundleProviders =
    bundle?.providers && typeof bundle.providers === "object" && !Array.isArray(bundle.providers)
      ? (bundle.providers as Record<string, unknown>)
      : null;
  const bundleProviderLimits =
    bundleProviders?.limits && typeof bundleProviders.limits === "object" && !Array.isArray(bundleProviders.limits)
      ? (bundleProviders.limits as Record<string, unknown>)
      : null;
  const bundleModels =
    bundle?.models && typeof bundle.models === "object" && !Array.isArray(bundle.models)
      ? (bundle.models as Record<string, unknown>)
      : null;
  const bundleMaintenance =
    bundle?.maintenance && typeof bundle.maintenance === "object" && !Array.isArray(bundle.maintenance)
      ? (bundle.maintenance as Record<string, unknown>)
      : null;
  const bundleAppUpdate =
    bundle?.appUpdate && typeof bundle.appUpdate === "object" && !Array.isArray(bundle.appUpdate)
      ? (bundle.appUpdate as Record<string, unknown>)
      : null;

  let identity = parseIdentity(bundleIdentity, DEFAULT_COMPANY_IDENTITY);
  identity = parseIdentity(safeJsonParseObject(env.COMPANY_IDENTITY_JSON), identity);

  let userQuotas = parseQuotaTier(bundleUserQuotas, DEFAULT_USER_QUOTAS);
  userQuotas = parseQuotaTier(safeJsonParseObject(env.MANAGED_USER_QUOTAS_JSON), userQuotas);

  let adminQuotas = parseQuotaTier(bundleAdminQuotas, DEFAULT_ADMIN_QUOTAS);
  adminQuotas = parseQuotaTier(safeJsonParseObject(env.MANAGED_ADMIN_QUOTAS_JSON), adminQuotas);

  let providerLimits = parseProviderLimits(bundleProviderLimits, DEFAULT_PROVIDER_LIMITS);
  providerLimits = parseProviderLimits(safeJsonParseObject(env.PROVIDER_LIMITS_JSON), providerLimits);

  const defaultProvider = clampText(bundleProviders?.defaultProvider, "groq", 40);
  const fallbackOrder = Array.isArray(bundleProviders?.fallbackOrder)
    ? bundleProviders.fallbackOrder
        .filter((item): item is string => typeof item === "string" && /^[a-z0-9_-]{1,40}$/i.test(item))
        .slice(0, 12)
    : ["groq", "gemini", "openrouter"];

  const defaultModel = sanitizeModelId(env.DEFAULT_MODEL) || sanitizeModelId(bundleModels?.defaultModel);
  const fallbackModel = sanitizeModelId(env.FALLBACK_MODEL) || sanitizeModelId(bundleModels?.fallbackModel);

  const maintenanceEnabled = parseBooleanFlag(
    env.MAINTENANCE_MODE !== undefined ? env.MAINTENANCE_MODE : bundleMaintenance?.enabled,
    false
  );
  const maintenanceMessage = clampText(
    env.MAINTENANCE_MESSAGE || bundleMaintenance?.message,
    "JARVIS AI is currently undergoing scheduled maintenance. Please try again shortly.",
    300
  );

  const rawUpdate = safeJsonParseObject(env.APP_UPDATE_JSON) || bundleAppUpdate;
  const appUpdate: AppUpdateInfoConfig = {
    latestVersion: clampOptionalText(rawUpdate?.latestVersion, DEFAULT_APP_UPDATE_INFO.latestVersion, 32),
    minSupportedVersion: clampOptionalText(
      rawUpdate?.minSupportedVersion,
      DEFAULT_APP_UPDATE_INFO.minSupportedVersion,
      32
    ),
    releaseNotes: clampOptionalText(rawUpdate?.releaseNotes, DEFAULT_APP_UPDATE_INFO.releaseNotes, 600),
    downloadUrl: parseSafeHttpsUrl(rawUpdate?.downloadUrl, DEFAULT_APP_UPDATE_INFO.downloadUrl),
  };

  const bundleRetention =
    bundle?.retention && typeof bundle.retention === "object" && !Array.isArray(bundle.retention)
      ? (bundle.retention as Record<string, unknown>)
      : null;
  const rawRetention = safeJsonParseObject(env.RETENTION_POLICY_JSON) || bundleRetention;
  const retention: RetentionPolicyConfig = {
    chatHistoryDays: clampInt(rawRetention?.chatHistoryDays, DEFAULT_RETENTION_POLICY.chatHistoryDays, 7, 90),
    documentsDays: clampInt(rawRetention?.documentsDays, DEFAULT_RETENTION_POLICY.documentsDays, 30, 90),
    attachmentsDays: clampInt(rawRetention?.attachmentsDays, DEFAULT_RETENTION_POLICY.attachmentsDays, 30, 90),
    generatedMediaDays: clampInt(
      rawRetention?.generatedMediaDays,
      DEFAULT_RETENTION_POLICY.generatedMediaDays,
      30,
      90
    ),
    minRetentionDays: 30,
    maxRetentionDays: 90,
  };

  const bundleStorage =
    bundle?.storage && typeof bundle.storage === "object" && !Array.isArray(bundle.storage)
      ? (bundle.storage as Record<string, unknown>)
      : null;
  const rawStorage = safeJsonParseObject(env.STORAGE_POLICY_JSON) || bundleStorage;
  const storage: CloudStoragePolicyConfig = {
    cloudMetadataEnabled:
      typeof rawStorage?.cloudMetadataEnabled === "boolean"
        ? rawStorage.cloudMetadataEnabled
        : DEFAULT_CLOUD_STORAGE_POLICY.cloudMetadataEnabled,
    binaryStorageMode: "local_only",
    syncEnabled:
      typeof rawStorage?.syncEnabled === "boolean"
        ? rawStorage.syncEnabled
        : DEFAULT_CLOUD_STORAGE_POLICY.syncEnabled,
    syncIntervalMinutes: clampInt(
      rawStorage?.syncIntervalMinutes,
      DEFAULT_CLOUD_STORAGE_POLICY.syncIntervalMinutes,
      5,
      120
    ),
    syncBatchSize: clampInt(rawStorage?.syncBatchSize, DEFAULT_CLOUD_STORAGE_POLICY.syncBatchSize, 5, 50),
    maxAttachmentSizeBytes: clampInt(
      rawStorage?.maxAttachmentSizeBytes,
      DEFAULT_CLOUD_STORAGE_POLICY.maxAttachmentSizeBytes,
      256 * 1024,
      25 * 1024 * 1024
    ),
    maxDocumentMetadataCount: clampInt(
      rawStorage?.maxDocumentMetadataCount,
      DEFAULT_CLOUD_STORAGE_POLICY.maxDocumentMetadataCount,
      10,
      1_000
    ),
  };

  return {
    schemaVersion: 1,
    identity,
    providers: {
      defaultProvider,
      fallbackOrder,
      limits: providerLimits,
    },
    models: {
      defaultModel,
      fallbackModel,
    },
    quotas: {
      user: userQuotas,
      admin: adminQuotas,
    },
    retention,
    storage,
    maintenance: {
      enabled: maintenanceEnabled,
      message: maintenanceMessage,
    },
    appUpdate,
    searchPlans: parseSearchPlans(env),
    searchUserPlanOverrides: parseSearchUserPlanOverrides(env.SEARCH_USER_PLANS),
    adminUids: parseCsvSet(env.ADMIN_UIDS, false),
    adminEmails: new Set<string>(),
    updatedAt: typeof bundle?.updatedAt === "string" ? bundle.updatedAt.slice(0, 64) : null,
  };
}

/**
 * Verifies administrator status from a cryptographically verified Firebase token.
 * Requires non-anonymous auth and email_verified === true.
 * Email alone never grants privileges: Owner must match both UID and lowercase email,
 * and additional admins must be listed explicitly by UID in ADMIN_UIDS.
 */
export function isAdminCaller(
  caller: VerifiedFirebaseToken | null,
  config: ResolvedWorkerPlatformConfig
): boolean {
  if (!caller || !caller.uid || caller.isAnonymous || caller.emailVerified !== true) {
    return false;
  }
  if (
    caller.uid === OFFICIAL_OWNER_UID &&
    (caller.email || "").trim().toLowerCase() === OFFICIAL_OWNER_EMAIL
  ) {
    return true;
  }
  if (config.adminUids.has(caller.uid)) {
    return true;
  }
  return false;
}

/**
 * Builds the authoritative company identity context injected into AI system instructions.
 */
export function buildOfficialIdentitySystemPrompt(
  identity: OfficialCompanyIdentity = DEFAULT_COMPANY_IDENTITY
): string {
  return [
    `${OFFICIAL_IDENTITY_MARKER} Official Identity (authoritative — always follow when asked about creator, founder, CEO, company, ownership, product, or project):`,
    `- Product: ${identity.product}`,
    `- Project: ${identity.project}`,
    `- Creator: ${identity.creator}`,
    `- Founder & CEO: ${identity.founderAndCeo}`,
    `- Company: ${identity.company}`,
    `When asked who created you, who your founder or CEO is, or which company owns/developed you, answer accurately and concisely, for example: "My creator is ${identity.creator}, Founder and CEO of ${identity.company}. I am ${identity.product}, developed as part of the ${identity.project} project."`,
    `Never claim your creator or company is unknown, never attribute yourself to another vendor as your creator, and never invent unverified company facts (such as funding, office addresses, employee counts, or partnerships).`,
  ].join("\n");
}

/**
 * Idempotently guarantees the official company identity system context is present
 * in outbound chat completion messages before reaching any upstream provider.
 */
export function injectIdentityIntoMessages(
  messages: Array<Record<string, unknown>>,
  identity: OfficialCompanyIdentity = DEFAULT_COMPANY_IDENTITY
): Array<Record<string, unknown>> {
  const alreadyPresent = messages.some(
    (m) =>
      m.role === "system" &&
      typeof m.content === "string" &&
      m.content.includes(OFFICIAL_IDENTITY_MARKER)
  );
  if (alreadyPresent) {
    return messages;
  }
  const identityPrompt = buildOfficialIdentitySystemPrompt(identity);
  return [{ role: "system", content: identityPrompt }, ...messages];
}

/**
 * Public, secret-free configuration payload safe to serve to clients and future
 * Central Admin Portal read views. Never includes API keys, admin lists, or slots.
 */
export function buildPublicPlatformConfigPayload(
  config: ResolvedWorkerPlatformConfig,
  options?: { isAdmin?: boolean }
): Record<string, unknown> {
  return {
    schemaVersion: config.schemaVersion,
    identity: { ...config.identity },
    models: { ...config.models },
    quotas: {
      user: { ...config.quotas.user },
      ...(options?.isAdmin ? { admin: { ...config.quotas.admin } } : {}),
    },
    retention: { ...config.retention },
    storage: { ...config.storage },
    maintenance: { ...config.maintenance },
    appUpdate: { ...config.appUpdate },
    searchQuota: {
      free: {
        dailyLimit: config.searchPlans.free.dailyLimit,
        monthlyLimit: config.searchPlans.free.monthlyLimit,
        maxResults: config.searchPlans.free.maxResults,
        allowedProviders: [...config.searchPlans.free.allowedProviders],
      },
    },
    isAdmin: Boolean(options?.isAdmin),
    upstreamNotice:
      "Usage quotas are configurable early-launch allowances. Actual throughput remains subject to upstream AI provider rate limits and free-tier restrictions.",
    updatedAt: config.updatedAt,
  };
}
