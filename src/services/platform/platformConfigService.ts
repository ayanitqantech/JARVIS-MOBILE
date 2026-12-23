import {
  DEFAULT_CLOUD_STORAGE_POLICY,
  DEFAULT_RETENTION_POLICY,
  OFFICIAL_COMPANY_IDENTITY,
} from "../../constants/jarvisDefaults";
import type {
  CloudStoragePolicyConfig,
  ManagedUsageLimitsConfig,
  OfficialCompanyIdentity,
  PublicPlatformConfig,
  RetentionPolicyConfig,
} from "../../types/jarvis";

/**
 * Client-side cache for centralized, non-secret JARVIS platform configuration
 * managed by the backend (Cloudflare Worker `/config` and/or Firestore `app_config/public`).
 *
 * Security boundary: NEVER stores API keys, secret tokens, or private admin lists.
 */

const STORAGE_KEY = "jarvis_public_platform_config_v1";

export const DEFAULT_PUBLIC_COMPANY_IDENTITY: OfficialCompanyIdentity = {
  ...OFFICIAL_COMPANY_IDENTITY,
};

let cachedConfig: Partial<PublicPlatformConfig> | null = null;
let lastFetchedAtMs = 0;
let loadedFromStorage = false;
const CONFIG_TTL_MS = 10 * 60 * 1_000;

function readStorageCache(): Partial<PublicPlatformConfig> | null {
  if (loadedFromStorage) return cachedConfig;
  loadedFromStorage = true;
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    cachedConfig = sanitizePartialPublicConfig(parsed as Record<string, unknown>);
    return cachedConfig;
  } catch {
    return null;
  }
}

function writeStorageCache(cfg: Partial<PublicPlatformConfig> | null): void {
  cachedConfig = cfg;
  loadedFromStorage = true;
  try {
    if (typeof localStorage === "undefined") return;
    if (!cfg) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Non-fatal storage error
  }
}

function sanitizeText(raw: unknown, fallback: string, maxLen: number): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
}

function sanitizeQuotaPatch(
  raw: unknown
): ManagedUsageLimitsConfig | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const num = (k: string, min: number, max: number): number | undefined => {
    const v = o[k];
    if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
    return Math.min(max, Math.max(min, Math.floor(v)));
  };
  const dailyRequests = num("dailyRequests", 1, 100_000);
  const perChatRequests = num("perChatRequests", 1, 50_000);
  const maxInputChars = num("maxInputChars", 256, 250_000);
  const maxOutputChars = num("maxOutputChars", 256, 250_000);
  const dailyTotalChars = num("dailyTotalChars", 1_000, 100_000_000);
  const cooldownMs = num("cooldownMs", 0, 60_000);
  if (
    dailyRequests === undefined ||
    perChatRequests === undefined ||
    maxInputChars === undefined ||
    maxOutputChars === undefined ||
    dailyTotalChars === undefined ||
    cooldownMs === undefined
  ) {
    return undefined;
  }
  return {
    dailyRequests,
    monthlyRequests: num("monthlyRequests", 1, 2_000_000),
    perChatRequests,
    maxInputChars,
    maxOutputChars,
    dailyTotalChars,
    monthlyTotalChars: num("monthlyTotalChars", 1_000, 1_000_000_000),
    cooldownMs,
    requestsPerMinute: num("requestsPerMinute", 1, 600),
    modelsRequestsPerMinute: num("modelsRequestsPerMinute", 1, 300),
    maxMessages: num("maxMessages", 1, 500),
    maxCompletionTokens: num("maxCompletionTokens", 128, 32_768),
  };
}

export function sanitizePartialPublicConfig(
  raw: Record<string, unknown>
): Partial<PublicPlatformConfig> {
  const out: Partial<PublicPlatformConfig> = {};

  if (raw.identity && typeof raw.identity === "object" && !Array.isArray(raw.identity)) {
    const id = raw.identity as Record<string, unknown>;
    const company = sanitizeText(id.company, DEFAULT_PUBLIC_COMPANY_IDENTITY.company, 120);
    out.identity = {
      creator: sanitizeText(id.creator, DEFAULT_PUBLIC_COMPANY_IDENTITY.creator, 120),
      founderAndCeo: sanitizeText(id.founderAndCeo, DEFAULT_PUBLIC_COMPANY_IDENTITY.founderAndCeo, 120),
      company,
      product: sanitizeText(id.product, DEFAULT_PUBLIC_COMPANY_IDENTITY.product, 120),
      project: sanitizeText(id.project, DEFAULT_PUBLIC_COMPANY_IDENTITY.project, 120),
      attribution: sanitizeText(id.attribution, `Developed by ${company}`, 160),
    };
  }

  if (raw.models && typeof raw.models === "object" && !Array.isArray(raw.models)) {
    const m = raw.models as Record<string, unknown>;
    out.models = {
      defaultModel: typeof m.defaultModel === "string" ? m.defaultModel.trim().slice(0, 128) : "",
      fallbackModel: typeof m.fallbackModel === "string" ? m.fallbackModel.trim().slice(0, 128) : "",
    };
  }

  if (raw.quotas && typeof raw.quotas === "object" && !Array.isArray(raw.quotas)) {
    const q = raw.quotas as Record<string, unknown>;
    const user = sanitizeQuotaPatch(q.user);
    const admin = sanitizeQuotaPatch(q.admin);
    if (user) {
      out.quotas = { user, ...(admin ? { admin } : {}) };
    }
  }

  if (raw.maintenance && typeof raw.maintenance === "object" && !Array.isArray(raw.maintenance)) {
    const mt = raw.maintenance as Record<string, unknown>;
    out.maintenance = {
      enabled: mt.enabled === true,
      message: sanitizeText(
        mt.message,
        "JARVIS AI is currently undergoing scheduled maintenance. Please try again shortly.",
        300
      ),
    };
  }

  if (raw.appUpdate && typeof raw.appUpdate === "object" && !Array.isArray(raw.appUpdate)) {
    const up = raw.appUpdate as Record<string, unknown>;
    const rawUrl = typeof up.downloadUrl === "string" ? up.downloadUrl.trim() : "";
    let safeUrl = "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest";
    try {
      if (rawUrl && new URL(rawUrl).protocol === "https:") {
        safeUrl = rawUrl;
      }
    } catch {
      // Keep default HTTPS release URL
    }
    out.appUpdate = {
      latestVersion: typeof up.latestVersion === "string" ? up.latestVersion.trim().slice(0, 32) : "",
      minSupportedVersion:
        typeof up.minSupportedVersion === "string" ? up.minSupportedVersion.trim().slice(0, 32) : "",
      releaseNotes: typeof up.releaseNotes === "string" ? up.releaseNotes.trim().slice(0, 600) : "",
      downloadUrl: safeUrl,
    };
  }

  if (raw.retention && typeof raw.retention === "object" && !Array.isArray(raw.retention)) {
    const r = raw.retention as Record<string, unknown>;
    const clampDays = (val: unknown, fallback: number, min = 30, max = 90) =>
      typeof val === "number" && Number.isFinite(val)
        ? Math.min(max, Math.max(min, Math.floor(val)))
        : fallback;
    out.retention = {
      chatHistoryDays: clampDays(r.chatHistoryDays, DEFAULT_RETENTION_POLICY.chatHistoryDays, 7, 90),
      documentsDays: clampDays(r.documentsDays, DEFAULT_RETENTION_POLICY.documentsDays, 30, 90),
      attachmentsDays: clampDays(r.attachmentsDays, DEFAULT_RETENTION_POLICY.attachmentsDays, 30, 90),
      generatedMediaDays: clampDays(r.generatedMediaDays, DEFAULT_RETENTION_POLICY.generatedMediaDays, 30, 90),
      minRetentionDays: 30,
      maxRetentionDays: 90,
    };
  }

  if (raw.storage && typeof raw.storage === "object" && !Array.isArray(raw.storage)) {
    const s = raw.storage as Record<string, unknown>;
    const clampInt = (val: unknown, fallback: number, min: number, max: number) =>
      typeof val === "number" && Number.isFinite(val)
        ? Math.min(max, Math.max(min, Math.floor(val)))
        : fallback;
    out.storage = {
      cloudMetadataEnabled:
        typeof s.cloudMetadataEnabled === "boolean"
          ? s.cloudMetadataEnabled
          : DEFAULT_CLOUD_STORAGE_POLICY.cloudMetadataEnabled,
      binaryStorageMode: "local_only",
      syncEnabled:
        typeof s.syncEnabled === "boolean"
          ? s.syncEnabled
          : DEFAULT_CLOUD_STORAGE_POLICY.syncEnabled,
      syncIntervalMinutes: clampInt(s.syncIntervalMinutes, DEFAULT_CLOUD_STORAGE_POLICY.syncIntervalMinutes, 5, 120),
      syncBatchSize: clampInt(s.syncBatchSize, DEFAULT_CLOUD_STORAGE_POLICY.syncBatchSize, 5, 50),
      maxAttachmentSizeBytes: clampInt(
        s.maxAttachmentSizeBytes,
        DEFAULT_CLOUD_STORAGE_POLICY.maxAttachmentSizeBytes,
        256 * 1024,
        25 * 1024 * 1024
      ),
      maxDocumentMetadataCount: clampInt(
        s.maxDocumentMetadataCount,
        DEFAULT_CLOUD_STORAGE_POLICY.maxDocumentMetadataCount,
        10,
        1_000
      ),
    };
  }

  if (typeof raw.isAdmin === "boolean") {
    out.isAdmin = raw.isAdmin;
  }
  if (typeof raw.updatedAt === "string") {
    out.updatedAt = raw.updatedAt.slice(0, 64);
  }
  return out;
}

export function getActiveCompanyIdentity(): OfficialCompanyIdentity {
  const cached = readStorageCache();
  return cached?.identity || DEFAULT_PUBLIC_COMPANY_IDENTITY;
}

export function getActiveRetentionPolicy(): RetentionPolicyConfig {
  const cached = readStorageCache();
  return cached?.retention || { ...DEFAULT_RETENTION_POLICY };
}

export function getActiveCloudStoragePolicy(): CloudStoragePolicyConfig {
  const cached = readStorageCache();
  return cached?.storage || { ...DEFAULT_CLOUD_STORAGE_POLICY };
}

export function getCachedPlatformConfig(): Partial<PublicPlatformConfig> | null {
  return readStorageCache();
}

export function isCachedCallerAdmin(): boolean {
  return Boolean(readStorageCache()?.isAdmin);
}

export function setActivePlatformConfigCache(
  patch: Partial<PublicPlatformConfig> | null
): void {
  if (!patch) {
    lastFetchedAtMs = 0;
    writeStorageCache(null);
    return;
  }
  const merged = {
    ...(readStorageCache() || {}),
    ...patch,
  };
  lastFetchedAtMs = Date.now();
  writeStorageCache(merged);
}

export function resetPlatformConfigCacheForTests(): void {
  cachedConfig = null;
  lastFetchedAtMs = 0;
  loadedFromStorage = false;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
}

/**
 * Fetches non-secret platform config from the deployed Cloudflare Worker `/config`
 * (optionally attaching the user's Firebase ID token so verified admins receive
 * their admin tier metadata). Safe to call opportunistically; never blocks startup.
 */
export async function refreshPublicPlatformConfigFromWorker(params: {
  workerUrl: string;
  idToken?: string | null;
  force?: boolean;
  fetcher?: typeof fetch;
}): Promise<Partial<PublicPlatformConfig> | null> {
  const { workerUrl, idToken, force = false, fetcher = fetch } = params;
  const base = (workerUrl || "").trim().replace(/\/+$/, "");
  if (!base) return readStorageCache();

  const now = Date.now();
  if (!force && lastFetchedAtMs > 0 && now - lastFetchedAtMs < CONFIG_TTL_MS) {
    return readStorageCache();
  }

  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (idToken && idToken.trim()) {
      headers.Authorization = `Bearer ${idToken.trim()}`;
    }
    const res = await fetcher(`${base}/config`, { method: "GET", headers });
    if (!res.ok) return readStorageCache();
    const raw = (await res.json().catch(() => null)) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return readStorageCache();
    }
    const sanitized = sanitizePartialPublicConfig(raw as Record<string, unknown>);
    setActivePlatformConfigCache(sanitized);
    return sanitized;
  } catch {
    return readStorageCache();
  }
}
