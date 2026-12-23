import {
  DEFAULT_APP_UPDATE_SETTINGS,
  DEFAULT_CAPABILITY_DEFAULTS,
  DEFAULT_IMAGE_FILE_SETTINGS,
  DEFAULT_MEMORY_LIMITS,
  DEFAULT_NEURAL_SETTINGS,
  DEFAULT_VOICE_API_SETTINGS,
  VERIFIED_FREE_IMAGE_DEFAULT,
} from "../constants/jarvisDefaults";
import type {
  AccentColorPreset,
  AiExecutionMode,
  AppUpdateSettings,
  BackupMetadataRecord,
  CapabilityDefaultsMap,
  ImageFileSettings,
  ImageGenSlotId,
  ImageProviderId,
  MemoryLimitsConfig,
  NeuralSettings,
  ProviderMigrationDiagnostics,
  SignOutRetentionPolicy,
  ThemeMode,
  UniversalCapabilityKey,
  UniversalModelRecord,
  UniversalProviderInstance,
  VoiceApiSettings,
} from "../types/jarvis";
import {
  DEFAULT_ROUTING_PREFERENCES,
  type RoutingPreferences,
} from "./routing/routingEngine";
import { sanitizeSecretString } from "./secureKeyStorage";
import {
  hydratePersistentEntriesFromNative,
  mirrorPersistentValue,
  removePersistentValueNative,
  sanitizeSegment,
} from "./secureKeyStorage";

export type AccountBucket =
  | "memories"
  | "instructions"
  | "neural_settings"
  | "memory_limits"
  | "voice_settings"
  | "image_file_settings"
  | "image_slots_meta"
  | "quota_states"
  | "backup_history"
  | "app_update_settings"
  | "universal_providers"
  | "capability_defaults"
  | "universal_model_catalogs"
  | "migration_diagnostics"
  | "ui_color_mode"
  | "accent_color"
  | "routing_preferences"
  | "ai_execution_mode"
  | "managed_usage_ledger"
  | "personal_usage_ledger";

export type UiColorMode = ThemeMode;
const GLOBAL_COLOR_MODE_KEY = "jarvis_ui_color_mode";
const GLOBAL_ACCENT_COLOR_KEY = "jarvis_ui_accent_color";

const NAMESPACE_PREFIX = "jarvis_v2_";
const inMemoryFallbackStore = new Map<string, string>();

export function buildAccountStorageKey(
  uid: string,
  bucket: AccountBucket
): string {
  const cleanUid = uid.trim();
  if (!cleanUid) {
    throw new Error("Authenticated Firebase UID is required for local storage.");
  }
  return `${NAMESPACE_PREFIX}${sanitizeSegment(cleanUid)}_${bucket}`;
}

export function readAccountJson<T>(
  uid: string,
  bucket: AccountBucket,
  fallback: T
): T {
  const key = buildAccountStorageKey(uid, bucket);
  try {
    let raw: string | null = null;
    if (typeof window !== "undefined" && window.localStorage) {
      raw = window.localStorage.getItem(key);
    }
    if (raw === null) {
      raw = inMemoryFallbackStore.get(key) ?? null;
    }
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeAccountJson<T>(
  uid: string,
  bucket: AccountBucket,
  value: T
): number {
  const key = buildAccountStorageKey(uid, bucket);
  const serialized = JSON.stringify(value);
  inMemoryFallbackStore.set(key, serialized);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, serialized);
    }
  } catch {
    // Graceful degradation on storage quota pressure
  }
  void mirrorPersistentValue(key, serialized);
  return byteLengthUtf8(serialized);
}

export function removeAccountBucket(
  uid: string,
  bucket: AccountBucket
): void {
  const key = buildAccountStorageKey(uid, bucket);
  inMemoryFallbackStore.delete(key);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
  void removePersistentValueNative(key);
}

/**
 * Restores any persistent state mirrored in Android private filesDir (jarvis_persistent_state.json)
 * into WebView localStorage + in-memory cache if localStorage was wiped or evicted across updates.
 */
export async function hydrateAccountStoreFromNative(uid: string): Promise<number> {
  const safeUid = sanitizeSegment(uid);
  const prefixes = [
    `${NAMESPACE_PREFIX}${safeUid}_`,
    `jarvis_active_provider_${safeUid}`,
    `jarvis_provider_prefs_${safeUid}_`,
  ];
  let restoredCount = 0;

  for (const prefix of prefixes) {
    const nativeEntries = await hydratePersistentEntriesFromNative(prefix);
    for (const [k, v] of Object.entries(nativeEntries)) {
      if (typeof v !== "string" || !v) continue;
      const existingLocal =
        typeof window !== "undefined" && window.localStorage
          ? window.localStorage.getItem(k)
          : null;
      if (existingLocal === null) {
        inMemoryFallbackStore.set(k, v);
        try {
          if (typeof window !== "undefined" && window.localStorage) {
            window.localStorage.setItem(k, v);
          }
        } catch {
          // ignore
        }
        restoredCount += 1;
      }
    }
  }
  return restoredCount;
}

export function byteLengthUtf8(str: string): number {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 2;
}

export function measureAccountBucketBytes(
  uid: string,
  bucket: AccountBucket
): number {
  const key = buildAccountStorageKey(uid, bucket);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(key);
      if (raw) return byteLengthUtf8(raw);
    }
  } catch {
    // ignore
  }
  const mem = inMemoryFallbackStore.get(key);
  return mem ? byteLengthUtf8(mem) : 0;
}

export function getNeuralSettings(uid: string): NeuralSettings {
  const stored = readAccountJson<Partial<NeuralSettings>>(
    uid,
    "neural_settings",
    {}
  );
  return {
    ...DEFAULT_NEURAL_SETTINGS,
    ...stored,
    maxContextTurns: Math.min(
      Math.max(Number(stored.maxContextTurns) || DEFAULT_NEURAL_SETTINGS.maxContextTurns, 2),
      20
    ),
    maxRetrievedMemories: Math.min(
      Math.max(
        Number(stored.maxRetrievedMemories) || DEFAULT_NEURAL_SETTINGS.maxRetrievedMemories,
        0
      ),
      10
    ),
    signOutRetentionPolicy:
      stored.signOutRetentionPolicy === "wipe_local_on_signout"
        ? "wipe_local_on_signout"
        : "preserve_uid_vault",
  };
}

export function saveNeuralSettings(
  uid: string,
  patch: Partial<NeuralSettings>
): NeuralSettings {
  const next = { ...getNeuralSettings(uid), ...patch };
  writeAccountJson(uid, "neural_settings", next);
  return next;
}

export function getMemoryLimitsConfig(uid: string): MemoryLimitsConfig {
  const stored = readAccountJson<Partial<MemoryLimitsConfig>>(
    uid,
    "memory_limits",
    {}
  );
  return {
    ...DEFAULT_MEMORY_LIMITS,
    ...stored,
    maxItems: Math.min(Math.max(Number(stored.maxItems) || DEFAULT_MEMORY_LIMITS.maxItems, 10), 300),
    maxTotalBytes: Math.min(
      Math.max(Number(stored.maxTotalBytes) || DEFAULT_MEMORY_LIMITS.maxTotalBytes, 16 * 1024),
      512 * 1024
    ),
  };
}

export function saveMemoryLimitsConfig(
  uid: string,
  patch: Partial<MemoryLimitsConfig>
): MemoryLimitsConfig {
  const next = { ...getMemoryLimitsConfig(uid), ...patch };
  writeAccountJson(uid, "memory_limits", next);
  return next;
}

export function getVoiceApiSettings(uid: string): VoiceApiSettings {
  const stored = readAccountJson<Partial<VoiceApiSettings>>(
    uid,
    "voice_settings",
    {}
  );
  return {
    ...DEFAULT_VOICE_API_SETTINGS,
    ...stored,
    speechRate: Math.min(Math.max(Number(stored.speechRate) || 1.0, 0.7), 1.5),
  };
}

export function saveVoiceApiSettings(
  uid: string,
  patch: Partial<VoiceApiSettings>
): VoiceApiSettings {
  const next = { ...getVoiceApiSettings(uid), ...patch };
  writeAccountJson(uid, "voice_settings", next);
  return next;
}

const VALID_IMAGE_PROVIDER_IDS: ReadonlySet<string> = new Set([
  "google_gemini",
  "cloudflare",
  "openrouter",
  "openai",
  "together",
  "fireworks",
  "huggingface",
  "pollinations",
  "custom_http",
]);

export function getImageFileSettings(uid: string): ImageFileSettings {
  const stored = readAccountJson<Partial<ImageFileSettings>>(
    uid,
    "image_file_settings",
    {}
  );
  const imageGenProvider: ImageProviderId =
    typeof stored.imageGenProvider === "string" &&
    VALID_IMAGE_PROVIDER_IDS.has(stored.imageGenProvider)
      ? (stored.imageGenProvider as ImageProviderId)
      : DEFAULT_IMAGE_FILE_SETTINGS.imageGenProvider;

  const imageGenQuality =
    stored.imageGenQuality === "fast" ||
    stored.imageGenQuality === "balanced" ||
    stored.imageGenQuality === "high"
      ? stored.imageGenQuality
      : DEFAULT_IMAGE_FILE_SETTINGS.imageGenQuality;
  const defaultAspectRatio =
    stored.defaultAspectRatio === "1:1" ||
    stored.defaultAspectRatio === "3:4" ||
    stored.defaultAspectRatio === "4:3" ||
    stored.defaultAspectRatio === "9:16" ||
    stored.defaultAspectRatio === "16:9"
      ? stored.defaultAspectRatio
      : DEFAULT_IMAGE_FILE_SETTINGS.defaultAspectRatio;
  const cloudflareAuthMode =
    stored.cloudflareAuthMode === "byok_keystore" ||
    stored.cloudflareAuthMode === "custom_worker"
      ? stored.cloudflareAuthMode
      : "server_proxy";

  const defaultModelForResolved = "";

  return {
    ...DEFAULT_IMAGE_FILE_SETTINGS,
    ...stored,
    imageGenProvider,
    imageGenInstanceId:
      typeof stored.imageGenInstanceId === "string" &&
      stored.imageGenInstanceId.trim()
        ? stored.imageGenInstanceId.trim()
        : imageGenProvider,
    imageGenModelId:
      typeof stored.imageGenModelId === "string" && stored.imageGenModelId.trim()
        ? stored.imageGenModelId.trim()
        : defaultModelForResolved,
    imageGenQuality,
    defaultAspectRatio,
    allowExplicitImageFallback: Boolean(stored.allowExplicitImageFallback),
    strictFreeImageProtection:
      stored.strictFreeImageProtection === undefined
        ? true
        : Boolean(stored.strictFreeImageProtection),
    userCustomizedImageDefault: Boolean(stored.userCustomizedImageDefault),
    cloudflareAuthMode,
    cloudflareAccountId:
      typeof stored.cloudflareAccountId === "string"
        ? stored.cloudflareAccountId.trim().slice(0, 64)
        : "",
    cloudflareWorkerUrl:
      typeof stored.cloudflareWorkerUrl === "string"
        ? stored.cloudflareWorkerUrl.trim().slice(0, 300)
        : "",
    maxTempMediaItems: Math.min(
      Math.max(
        Number(stored.maxTempMediaItems) ||
          DEFAULT_IMAGE_FILE_SETTINGS.maxTempMediaItems,
        2
      ),
      20
    ),
  };
}

export function saveImageFileSettings(
  uid: string,
  patch: Partial<ImageFileSettings>,
  options?: { skipCapabilitySync?: boolean }
): ImageFileSettings {
  const next = { ...getImageFileSettings(uid), ...patch };
  writeAccountJson(uid, "image_file_settings", next);

  if (
    !options?.skipCapabilitySync &&
    (patch.imageGenProvider !== undefined ||
      patch.imageGenInstanceId !== undefined ||
      patch.imageGenModelId !== undefined ||
      patch.allowExplicitImageFallback !== undefined ||
      patch.strictFreeImageProtection !== undefined)
  ) {
    const currentCaps = getCapabilityDefaults(uid);
    const resolvedInstanceId =
      next.imageGenInstanceId?.trim() ||
      (next.imageGenProvider === "google_gemini"
        ? "gemini"
        : next.imageGenProvider);
    const updatedCaps: CapabilityDefaultsMap = {
      ...currentCaps,
      image_generation: {
        ...currentCaps.image_generation,
        providerInstanceId: resolvedInstanceId,
        modelId: next.imageGenModelId,
        allowFallback: Boolean(next.allowExplicitImageFallback),
        strictFreeOnly:
          next.strictFreeImageProtection ??
          (next.imageGenProvider === "cloudflare" &&
            !next.allowExplicitImageFallback),
      },
    };
    writeAccountJson(uid, "capability_defaults", updatedCaps);
  }

  return next;
}

export function getAppUpdateSettings(uid: string): AppUpdateSettings {
  const stored = readAccountJson<Partial<AppUpdateSettings>>(
    uid,
    "app_update_settings",
    {}
  );
  return {
    ...DEFAULT_APP_UPDATE_SETTINGS,
    ...stored,
    customManifestUrl:
      typeof stored.customManifestUrl === "string"
        ? stored.customManifestUrl.trim().slice(0, 500)
        : "",
    autoCheckOnLaunch: Boolean(stored.autoCheckOnLaunch),
    lastCheckedAtMs:
      typeof stored.lastCheckedAtMs === "number" ? stored.lastCheckedAtMs : null,
  };
}

export function saveAppUpdateSettings(
  uid: string,
  patch: Partial<AppUpdateSettings>
): AppUpdateSettings {
  const next = { ...getAppUpdateSettings(uid), ...patch };
  writeAccountJson(uid, "app_update_settings", next);
  return next;
}

export interface StoredImageSlotMeta {
  enabled: boolean;
  projectHint: string;
  discoveredImageModels?: string[];
  generationTestedAtMs?: number | null;
  reusedFromChatKey?: boolean;
}

export function getImageSlotsMeta(
  uid: string
): Record<ImageGenSlotId, StoredImageSlotMeta> {
  const stored = readAccountJson<Partial<Record<ImageGenSlotId, StoredImageSlotMeta>>>(
    uid,
    "image_slots_meta",
    {}
  );
  const normalize = (
    entry?: StoredImageSlotMeta
  ): StoredImageSlotMeta => ({
    enabled: entry?.enabled ?? true,
    projectHint: entry?.projectHint ?? "",
    discoveredImageModels: Array.isArray(entry?.discoveredImageModels)
      ? entry.discoveredImageModels
      : [],
    generationTestedAtMs:
      typeof entry?.generationTestedAtMs === "number"
        ? entry.generationTestedAtMs
        : null,
    reusedFromChatKey: Boolean(entry?.reusedFromChatKey),
  });
  return {
    gemini_image_primary: normalize(stored.gemini_image_primary),
    gemini_image_fallback_1: normalize(stored.gemini_image_fallback_1),
    gemini_image_fallback_2: normalize(stored.gemini_image_fallback_2),
  };
}

export function saveImageSlotMeta(
  uid: string,
  slotId: ImageGenSlotId,
  patch: Partial<StoredImageSlotMeta>
): Record<ImageGenSlotId, StoredImageSlotMeta> {
  const all = getImageSlotsMeta(uid);
  all[slotId] = { ...all[slotId], ...patch };
  writeAccountJson(uid, "image_slots_meta", all);
  return all;
}

export function getBackupHistory(uid: string): BackupMetadataRecord[] {
  const items = readAccountJson<BackupMetadataRecord[]>(uid, "backup_history", []);
  return Array.isArray(items)
    ? items.filter((item) => item && item.ownerUid === uid).slice(0, 25)
    : [];
}

export function appendBackupHistory(
  uid: string,
  record: BackupMetadataRecord
): BackupMetadataRecord[] {
  const cleanRecord: BackupMetadataRecord = { ...record, ownerUid: uid };
  const existing = getBackupHistory(uid).filter(
    (r) => r.backupId !== cleanRecord.backupId
  );
  const next = [cleanRecord, ...existing].slice(0, 25);
  writeAccountJson(uid, "backup_history", next);
  return next;
}

export function getSignOutRetentionPolicy(uid: string): SignOutRetentionPolicy {
  return getNeuralSettings(uid).signOutRetentionPolicy;
}

export function hasStoredBucket(uid: string, bucket: AccountBucket): boolean {
  const key = buildAccountStorageKey(uid, bucket);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (window.localStorage.getItem(key) !== null) return true;
    }
  } catch {
    // ignore
  }
  return inMemoryFallbackStore.has(key);
}

export function sanitizeProviderForPersistence(
  provider: UniversalProviderInstance
): UniversalProviderInstance {
  // Explicitly omit large discovered lists from provider meta (cached separately) and never store raw secrets
  return {
    ...provider,
    keySlots: (provider.keySlots || []).map((slot) => ({
      slotId: slot.slotId,
      label: slot.label,
      enabled: slot.enabled,
      priority: slot.priority,
      hasKey: Boolean(slot.hasKey),
      maskedKey: slot.maskedKey || "",
      storageMode: slot.storageMode,
      lastStatus: slot.lastStatus,
      lastErrorMessage: slot.lastErrorMessage,
      lastTestedAtMs: slot.lastTestedAtMs ?? null,
      cooldownUntilMs: slot.cooldownUntilMs ?? null,
    })),
    discoveredModels: (provider.discoveredModels || []).slice(0, 250),
  };
}

export function getStoredUniversalProviders(
  uid: string
): UniversalProviderInstance[] {
  const list = readAccountJson<UniversalProviderInstance[]>(
    uid,
    "universal_providers",
    []
  );
  return Array.isArray(list) ? list : [];
}

export function saveStoredUniversalProviders(
  uid: string,
  providers: UniversalProviderInstance[]
): UniversalProviderInstance[] {
  const sanitized = providers.map(sanitizeProviderForPersistence);
  writeAccountJson(uid, "universal_providers", sanitized);
  return sanitized;
}

export function getStoredModelCatalogs(
  uid: string
): Record<string, import("../types/jarvis").ModelCatalogCacheEntry> {
  const raw = readAccountJson<
    Record<string, import("../types/jarvis").ModelCatalogCacheEntry>
  >(uid, "universal_model_catalogs", {});
  return raw && typeof raw === "object" ? raw : {};
}

export function buildModelCatalogScopeKey(
  instanceId: string,
  endpoint?: string,
  credentialFingerprint?: string
): string {
  const normEp = (endpoint || "").trim().replace(/\/+$/, "").toLowerCase();
  if (!normEp && !credentialFingerprint) return instanceId;
  return `${instanceId}::${normEp}::${credentialFingerprint || "nokey"}`;
}

export function getStoredModelCatalogForScope(
  uid: string,
  instanceId: string,
  endpoint?: string,
  credentialFingerprint?: string
): import("../types/jarvis").ModelCatalogCacheEntry | null {
  const all = getStoredModelCatalogs(uid);
  const normEp = (endpoint || "").trim().replace(/\/+$/, "").toLowerCase();
  const scopedKey = buildModelCatalogScopeKey(
    instanceId,
    normEp,
    credentialFingerprint
  );
  if (all[scopedKey]) return all[scopedKey];
  const fallback = all[instanceId];
  if (!fallback) return null;
  // Strictly enforce endpoint + credential fingerprint isolation when caller supplies scope
  if (normEp && fallback.endpoint && fallback.endpoint !== normEp) {
    return null;
  }
  if (
    credentialFingerprint &&
    fallback.credentialFingerprint &&
    fallback.credentialFingerprint !== credentialFingerprint
  ) {
    return null;
  }
  return fallback;
}

export function saveStoredModelCatalogForInstance(
  uid: string,
  instanceId: string,
  models: UniversalModelRecord[],
  meta?: {
    endpoint?: string;
    credentialFingerprint?: string;
    ttlMs?: number;
    addedModelIds?: string[];
    removedModelIds?: string[];
  }
): void {
  const current = getStoredModelCatalogs(uid);
  const now = Date.now();
  const ttlMs = meta?.ttlMs ?? 10 * 60 * 1000;
  const entry: import("../types/jarvis").ModelCatalogCacheEntry = {
    fetchedAtMs: now,
    expiresAtMs: now + ttlMs,
    endpoint: meta?.endpoint,
    credentialFingerprint: meta?.credentialFingerprint,
    addedModelIds: meta?.addedModelIds?.slice(0, 100) || [],
    removedModelIds: meta?.removedModelIds?.slice(0, 100) || [],
    lastError: null,
    models: models.slice(0, 500),
  };
  current[instanceId] = entry;
  if (meta?.endpoint || meta?.credentialFingerprint) {
    const scopeKey = buildModelCatalogScopeKey(
      instanceId,
      meta.endpoint,
      meta.credentialFingerprint
    );
    current[scopeKey] = entry;
  }
  writeAccountJson(uid, "universal_model_catalogs", current);
}

export function recordModelCatalogRefreshError(
  uid: string,
  instanceId: string,
  errorMessage: string,
  meta?: { endpoint?: string; credentialFingerprint?: string }
): void {
  const current = getStoredModelCatalogs(uid);
  const cleanError = sanitizeSecretString(errorMessage).slice(0, 240);
  const keys = [instanceId];
  if (meta?.endpoint || meta?.credentialFingerprint) {
    keys.push(
      buildModelCatalogScopeKey(
        instanceId,
        meta.endpoint,
        meta.credentialFingerprint
      )
    );
  }
  let changed = false;
  for (const key of keys) {
    const existing = current[key];
    if (!existing) continue;
    if (
      meta?.endpoint &&
      existing.endpoint &&
      existing.endpoint !== meta.endpoint
    ) {
      continue;
    }
    if (
      meta?.credentialFingerprint &&
      existing.credentialFingerprint &&
      existing.credentialFingerprint !== meta.credentialFingerprint
    ) {
      continue;
    }
    current[key] = { ...existing, lastError: cleanError };
    changed = true;
  }
  if (changed) {
    writeAccountJson(uid, "universal_model_catalogs", current);
  }
}

export function getCapabilityDefaults(uid: string): CapabilityDefaultsMap {
  const stored = readAccountJson<Partial<CapabilityDefaultsMap>>(
    uid,
    "capability_defaults",
    {}
  );
  const out = { ...DEFAULT_CAPABILITY_DEFAULTS };
  (Object.keys(DEFAULT_CAPABILITY_DEFAULTS) as UniversalCapabilityKey[]).forEach(
    (cap) => {
      const candidate = stored?.[cap];
      if (candidate && typeof candidate.providerInstanceId === "string") {
        out[cap] = {
          ...DEFAULT_CAPABILITY_DEFAULTS[cap],
          ...candidate,
        };
      }
    }
  );
  return out;
}

export function saveCapabilityDefaults(
  uid: string,
  patch: Partial<CapabilityDefaultsMap>
): CapabilityDefaultsMap {
  const current = getCapabilityDefaults(uid);
  const next: CapabilityDefaultsMap = { ...current };
  (Object.keys(patch) as UniversalCapabilityKey[]).forEach((cap) => {
    const val = patch[cap];
    if (val) {
      next[cap] = { ...current[cap], ...val };
    }
  });
  writeAccountJson(uid, "capability_defaults", next);

  // Sync image_generation default with ImageFileSettings when user updates image capability
  if (patch.image_generation) {
    const imgBinding = next.image_generation;
    const mappedImageProvider: ImageProviderId =
      imgBinding.providerInstanceId === "gemini" ||
      imgBinding.providerInstanceId === "google_gemini"
        ? "google_gemini"
        : VALID_IMAGE_PROVIDER_IDS.has(imgBinding.providerInstanceId)
          ? (imgBinding.providerInstanceId as ImageProviderId)
          : getImageFileSettings(uid).imageGenProvider;

    saveImageFileSettings(
      uid,
      {
        imageGenProvider: mappedImageProvider,
        imageGenInstanceId: imgBinding.providerInstanceId,
        imageGenModelId: imgBinding.modelId,
        allowExplicitImageFallback: Boolean(imgBinding.allowFallback),
        strictFreeImageProtection: imgBinding.strictFreeOnly ?? true,
        userCustomizedImageDefault: true,
      },
      { skipCapabilitySync: true }
    );
  }

  return next;
}

/**
 * Initializes the verified free default image generation model (Cloudflare Workers AI · FLUX.1 Schnell)
 * on first launch or unconfigured accounts WITHOUT ever overwriting an explicit user configuration.
 */
export function bootstrapDefaultCapabilities(uid: string): {
  imageFileSettings: ImageFileSettings;
  capabilityDefaults: CapabilityDefaultsMap;
  appliedFreeImageDefault: boolean;
} {
  const hasSavedImagePrefs = hasStoredBucket(uid, "image_file_settings");
  const hasSavedCapDefaults = hasStoredBucket(uid, "capability_defaults");

  let imageSettings = getImageFileSettings(uid);
  let capDefaults = getCapabilityDefaults(uid);
  let appliedFreeImageDefault = false;

  if (!hasSavedImagePrefs && !hasSavedCapDefaults) {
    imageSettings = saveImageFileSettings(
      uid,
      {
        imageGenProvider: VERIFIED_FREE_IMAGE_DEFAULT.providerId,
        imageGenInstanceId: VERIFIED_FREE_IMAGE_DEFAULT.instanceId,
        imageGenModelId: "",
        allowExplicitImageFallback: false,
        strictFreeImageProtection: true,
        userCustomizedImageDefault: false,
      },
      { skipCapabilitySync: true }
    );
    capDefaults = {
      ...capDefaults,
      image_generation: {
        providerInstanceId: VERIFIED_FREE_IMAGE_DEFAULT.instanceId,
        modelId: "",
        protocol: "cloudflare_workers_ai",
        allowFallback: false,
        strictFreeOnly: true,
      },
    };
    writeAccountJson(uid, "capability_defaults", capDefaults);
    appliedFreeImageDefault = true;
  } else if (hasSavedImagePrefs && !hasSavedCapDefaults) {
    // Preserve existing user image choice inside capability_defaults
    capDefaults = {
      ...capDefaults,
      image_generation: {
        providerInstanceId:
          imageSettings.imageGenInstanceId ||
          (imageSettings.imageGenProvider === "google_gemini"
            ? "gemini"
            : imageSettings.imageGenProvider),
        modelId: imageSettings.imageGenModelId,
        allowFallback: Boolean(imageSettings.allowExplicitImageFallback),
        strictFreeOnly:
          imageSettings.strictFreeImageProtection ??
          imageSettings.imageGenProvider === "cloudflare",
      },
    };
    writeAccountJson(uid, "capability_defaults", capDefaults);
  }

  return {
    imageFileSettings: imageSettings,
    capabilityDefaults: capDefaults,
    appliedFreeImageDefault,
  };
}

export function getProviderMigrationDiagnostics(
  uid: string
): ProviderMigrationDiagnostics {
  const stored = readAccountJson<Partial<ProviderMigrationDiagnostics>>(
    uid,
    "migration_diagnostics",
    {}
  );
  return {
    lastRunAtMs: typeof stored.lastRunAtMs === "number" ? stored.lastRunAtMs : 0,
    migratedSources: Array.isArray(stored.migratedSources)
      ? stored.migratedSources.filter((s): s is string => typeof s === "string")
      : [],
    duplicateInstancesMerged: Array.isArray(stored.duplicateInstancesMerged)
      ? stored.duplicateInstancesMerged
      : [],
    conflicts: Array.isArray(stored.conflicts) ? stored.conflicts : [],
  };
}

export function saveProviderMigrationDiagnostics(
  uid: string,
  report: ProviderMigrationDiagnostics
): ProviderMigrationDiagnostics {
  writeAccountJson(uid, "migration_diagnostics", report);
  return report;
}

export function wipeUidAccountData(uid: string): void {
  const buckets: AccountBucket[] = [
    "memories",
    "instructions",
    "neural_settings",
    "memory_limits",
    "voice_settings",
    "image_file_settings",
    "image_slots_meta",
    "quota_states",
    "backup_history",
    "app_update_settings",
    "universal_providers",
    "capability_defaults",
    "universal_model_catalogs",
    "migration_diagnostics",
    "ui_color_mode",
    "accent_color",
    "routing_preferences",
  ];
  for (const bucket of buckets) {
    removeAccountBucket(uid, bucket);
  }
  const safeUid = sanitizeSegment(uid);
  void removePersistentValueNative(`jarvis_active_provider_${safeUid}`);
  void removePersistentValueNative(`jarvis_provider_prefs_${safeUid}_groq`);
  void removePersistentValueNative(`jarvis_provider_prefs_${safeUid}_openai`);
  void removePersistentValueNative(`jarvis_provider_prefs_${safeUid}_gemini`);

  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const toDelete: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i);
        if (
          k &&
          (k.startsWith(`${NAMESPACE_PREFIX}${safeUid}_`) ||
            k.startsWith(`jarvis_active_provider_${safeUid}`) ||
            k.startsWith(`jarvis_provider_prefs_${safeUid}_`) ||
            k.startsWith(`jarvis_model_cache_v1:${safeUid}:`))
        ) {
          toDelete.push(k);
        }
      }
      toDelete.forEach((k) => window.localStorage.removeItem(k));
    }
  } catch {
    // ignore
  }
}

export function resolveEffectiveTheme(mode: UiColorMode): "light" | "dark" {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "light";
}

export function applyDocumentColorMode(
  mode: UiColorMode,
  accent?: AccentColorPreset
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!root?.classList) return;
  const effective = resolveEffectiveTheme(mode);
  if (effective === "light") {
    root.classList.remove("dark");
    root.classList.add("light");
    root.style.colorScheme = "light";
  } else {
    root.classList.remove("light");
    root.classList.add("dark");
    root.style.colorScheme = "dark";
  }
  if (accent) {
    root.dataset.accent = accent;
  }
}

export function getUiColorMode(uid?: string | null): UiColorMode {
  if (uid && uid.trim()) {
    const stored = readAccountJson<string>(uid, "ui_color_mode", "");
    if (stored === "light" || stored === "dark" || stored === "system") {
      return stored;
    }
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const globalStored = window.localStorage.getItem(GLOBAL_COLOR_MODE_KEY);
      if (
        globalStored === "light" ||
        globalStored === "dark" ||
        globalStored === "system"
      ) {
        return globalStored;
      }
    }
  } catch {
    // ignore
  }
  return "light";
}

export function saveUiColorMode(
  uid: string | null | undefined,
  mode: UiColorMode
): UiColorMode {
  const normalized: UiColorMode =
    mode === "dark" || mode === "system" ? mode : "light";
  if (uid && uid.trim()) {
    writeAccountJson(uid, "ui_color_mode", normalized);
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(GLOBAL_COLOR_MODE_KEY, normalized);
    }
  } catch {
    // ignore
  }
  applyDocumentColorMode(normalized);
  return normalized;
}

const VALID_ACCENTS: ReadonlySet<string> = new Set([
  "indigo",
  "blue",
  "teal",
  "emerald",
  "violet",
]);

export function getAccentColor(uid?: string | null): AccentColorPreset {
  if (uid && uid.trim()) {
    const stored = readAccountJson<string>(uid, "accent_color", "");
    if (VALID_ACCENTS.has(stored)) {
      return stored as AccentColorPreset;
    }
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const globalStored = window.localStorage.getItem(GLOBAL_ACCENT_COLOR_KEY);
      if (globalStored && VALID_ACCENTS.has(globalStored)) {
        return globalStored as AccentColorPreset;
      }
    }
  } catch {
    // ignore
  }
  return "indigo";
}

export function saveAccentColor(
  uid: string | null | undefined,
  accent: AccentColorPreset
): AccentColorPreset {
  const normalized: AccentColorPreset = VALID_ACCENTS.has(accent)
    ? accent
    : "indigo";
  if (uid && uid.trim()) {
    writeAccountJson(uid, "accent_color", normalized);
  }
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(GLOBAL_ACCENT_COLOR_KEY, normalized);
    }
  } catch {
    // ignore
  }
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.dataset.accent = normalized;
  }
  return normalized;
}

export function getRoutingPreferences(uid: string): RoutingPreferences {
  const stored = readAccountJson<Partial<RoutingPreferences>>(
    uid,
    "routing_preferences",
    {}
  );
  return {
    defaultGatewayId:
      stored.defaultGatewayId === null
        ? null
        : typeof stored.defaultGatewayId === "string"
          ? stored.defaultGatewayId
          : DEFAULT_ROUTING_PREFERENCES.defaultGatewayId,
    gatewayPriorityOrder: Array.isArray(stored.gatewayPriorityOrder)
      ? stored.gatewayPriorityOrder.filter((x): x is string => typeof x === "string")
      : [...DEFAULT_ROUTING_PREFERENCES.gatewayPriorityOrder],
    directProviderFallbackOrder: Array.isArray(stored.directProviderFallbackOrder)
      ? stored.directProviderFallbackOrder.filter(
          (x): x is string => typeof x === "string"
        )
      : [...DEFAULT_ROUTING_PREFERENCES.directProviderFallbackOrder],
    autoFailoverEnabled:
      typeof stored.autoFailoverEnabled === "boolean"
        ? stored.autoFailoverEnabled
        : DEFAULT_ROUTING_PREFERENCES.autoFailoverEnabled,
    groqAutoFallbackEnabled:
      typeof stored.groqAutoFallbackEnabled === "boolean"
        ? stored.groqAutoFallbackEnabled
        : DEFAULT_ROUTING_PREFERENCES.groqAutoFallbackEnabled,
    connectTimeoutMs: Math.min(
      Math.max(
        Number(stored.connectTimeoutMs) ||
          DEFAULT_ROUTING_PREFERENCES.connectTimeoutMs,
        5_000
      ),
      60_000
    ),
  };
}

export function saveRoutingPreferences(
  uid: string,
  patch: Partial<RoutingPreferences>
): RoutingPreferences {
  const next: RoutingPreferences = {
    ...getRoutingPreferences(uid),
    ...patch,
  };
  writeAccountJson(uid, "routing_preferences", next);
  return next;
}

export function getAiExecutionMode(uid?: string | null): AiExecutionMode | null {
  if (!uid) return null;
  const saved = readAccountJson<AiExecutionMode | null>(
    uid,
    "ai_execution_mode",
    null
  );
  return saved === "managed" || saved === "personal" ? saved : null;
}

export function saveAiExecutionMode(
  uid: string,
  mode: AiExecutionMode
): AiExecutionMode {
  writeAccountJson(uid, "ai_execution_mode", mode);
  return mode;
}
