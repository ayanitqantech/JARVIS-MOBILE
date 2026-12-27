import { registerPlugin } from "@capacitor/core";
import type {
  KeyStorageMode,
  KeystoreDiagnosticsReport,
  KeystoreEntryStatus,
  ProviderId,
  QuotaSlotId,
} from "../types/jarvis";
import { isNativeIos, isNativeMobile } from "./platform/devicePlatform";

interface SecureKeyStoreGetResult {
  value: string | null;
  status?: KeystoreEntryStatus;
  recoverable?: boolean;
  errorMessage?: string;
}

interface SecureKeyStoreDiagnosticsNative {
  keystoreReady?: boolean;
  totalEntries?: number;
  healthyCount?: number;
  corruptedKeys?: string[];
  keyInvalidatedKeys?: string[];
  persistentStateBytes?: number;
  storageLocation?: string;
}

interface SecureKeyStorePlugin {
  setItem(options: {
    key: string;
    value: string;
    namespace?: string;
  }): Promise<void>;
  getItem(options: { key: string }): Promise<SecureKeyStoreGetResult>;
  removeItem(options: { key: string }): Promise<void>;
  clearAll(): Promise<void>;
  getDiagnostics(): Promise<SecureKeyStoreDiagnosticsNative>;
  setPersistentValue(options: { key: string; value: string }): Promise<void>;
  getPersistentValue(options: { key: string }): Promise<{ value: string | null }>;
  removePersistentValue(options: { key: string }): Promise<void>;
  getAllPersistentValues(options: {
    prefix?: string;
  }): Promise<{ entries?: Record<string, string> }>;
}

const SecureKeyStore = registerPlugin<SecureKeyStorePlugin>("SecureKeyStore");

// Browser preview fallback: API keys stay strictly in-memory for the active tab session.
const webSessionKeys = new Map<string, string>();
const webSessionPrefs = new Map<string, LocalProviderPrefs>();
const webSessionActiveProvider = new Map<string, ProviderId>();
const webNativePersistentMirror = new Map<string, string>();

// Tracks Keystore slots whose ciphertext could NOT be decrypted without silently deleting them.
const corruptedSlotStatusMap = new Map<
  string,
  { slotId: string; status: KeystoreEntryStatus; errorMessage: string }
>();

export interface LocalProviderPrefs {
  customEndpoint?: string;
}

const VALID_PROVIDER_IDS: ReadonlySet<ProviderId> = new Set([
  "groq",
  "openai",
  "gemini",
]);

const VALID_SECRET_SLOTS: ReadonlySet<string> = new Set([
  "groq",
  "openai",
  "gemini",
  "gemini_image_primary",
  "gemini_image_fallback_1",
  "gemini_image_fallback_2",
  "cloudflare_api_token",
  "voice_gemini",
  "voice_elevenlabs",
  "voice_openai",
]);

export function resolveNamespaceForSlot(slotId: string): string {
  if (slotId === "cloudflare_api_token" || slotId.startsWith("cloudflare:")) {
    return "cloudflare";
  }
  if (slotId.startsWith("gemini_image_")) return "image";
  if (slotId.startsWith("voice_")) return "voice";
  if (slotId === "groq" || slotId === "openai" || slotId === "gemini") {
    return "chat";
  }
  if (slotId.startsWith("search_")) return "search";
  if (slotId.startsWith("uprov:")) return "universal";
  return "app_meta";
}

const STORAGE_KEY_SAFE_CHARS = /[^a-zA-Z0-9_.:-]/g;

export function sanitizeSegment(raw: string): string {
  return raw.replace(STORAGE_KEY_SAFE_CHARS, "_").slice(0, 80) || "anon";
}

function makeApiKeyStorageKey(uid: string, providerId: ProviderId): string {
  return `jarvis_apikey_${sanitizeSegment(uid)}_${providerId}`;
}

function makeScopedSecretKey(uid: string, slotId: string): string {
  if (!VALID_SECRET_SLOTS.has(slotId)) {
    throw new Error(`Unsupported secret slot: ${String(slotId)}`);
  }
  return `jarvis_slotkey_${sanitizeSegment(uid)}_${sanitizeSegment(slotId)}`;
}

function makeUniversalSecretKey(
  uid: string,
  instanceId: string,
  slotId: string
): string {
  return `jarvis_uprov_${sanitizeSegment(uid)}_${sanitizeSegment(
    instanceId
  )}_${sanitizeSegment(slotId)}`;
}

const VALID_BYOK_SEARCH_PROVIDERS: ReadonlySet<string> = new Set([
  "firecrawl",
  "tavily",
  "exa",
  "brave",
  "custom_searxng",
]);

function makeSearchApiKeyStorageKey(uid: string, providerId: string): string {
  const cleaned = providerId.trim().toLowerCase();
  if (!VALID_BYOK_SEARCH_PROVIDERS.has(cleaned)) {
    throw new Error(`Unsupported search provider key slot: ${String(providerId)}`);
  }
  return `jarvis_searchkey_${sanitizeSegment(uid)}_${cleaned}`;
}

export async function readSearchProviderApiKeyWithStatus(
  uid: string,
  providerId: string
): Promise<SecretReadResult> {
  const key = makeSearchApiKeyStorageKey(uid, providerId);
  return readSecretDetailed(key, `search_${providerId.trim().toLowerCase()}`);
}

export async function getSearchProviderApiKey(
  uid: string,
  providerId: string
): Promise<string> {
  const res = await readSearchProviderApiKeyWithStatus(uid, providerId);
  return res.value;
}

export async function setSearchProviderApiKey(
  uid: string,
  providerId: string,
  apiKey: string
): Promise<void> {
  const key = makeSearchApiKeyStorageKey(uid, providerId);
  await writeSecretByStorageKey(key, apiKey, `search_${providerId.trim().toLowerCase()}`);
}

export async function removeSearchProviderApiKey(
  uid: string,
  providerId: string
): Promise<void> {
  const key = makeSearchApiKeyStorageKey(uid, providerId);
  await removeSecretByStorageKey(key);
}

function makePrefsStorageKey(uid: string, providerId: ProviderId): string {
  return `jarvis_provider_prefs_${sanitizeSegment(uid)}_${providerId}`;
}

function makeActiveProviderStorageKey(uid: string): string {
  return `jarvis_active_provider_${sanitizeSegment(uid)}`;
}

function isNativeKeyStore(): boolean {
  return isNativeMobile();
}

export async function mirrorPersistentValue(
  key: string,
  value: string
): Promise<void> {
  webNativePersistentMirror.set(key, value);
  if (!isNativeKeyStore()) return;
  try {
    await SecureKeyStore.setPersistentValue({ key, value });
  } catch {
    // Best-effort mirror to native Application Support / filesDir
  }
}

export async function removePersistentValueNative(key: string): Promise<void> {
  webNativePersistentMirror.delete(key);
  if (!isNativeKeyStore()) return;
  try {
    await SecureKeyStore.removePersistentValue({ key });
  } catch {
    // ignore
  }
}

export async function hydratePersistentEntriesFromNative(
  prefix = ""
): Promise<Record<string, string>> {
  if (!isNativeKeyStore()) {
    const out: Record<string, string> = {};
    for (const [k, v] of webNativePersistentMirror.entries()) {
      if (!prefix || k.startsWith(prefix)) {
        out[k] = v;
      }
    }
    return out;
  }
  try {
    const res = await SecureKeyStore.getAllPersistentValues({ prefix });
    const entries = res?.entries;
    if (entries && typeof entries === "object") {
      return entries;
    }
  } catch {
    // ignore native read failure
  }
  return {};
}

export function getLocalActiveProvider(uid: string): ProviderId | null {
  const storageKey = makeActiveProviderStorageKey(uid);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(storageKey);
      if (raw && VALID_PROVIDER_IDS.has(raw as ProviderId)) {
        const providerId = raw as ProviderId;
        webSessionActiveProvider.set(storageKey, providerId);
        return providerId;
      }
    }
  } catch {
    // Fall back to session map
  }
  return webSessionActiveProvider.get(storageKey) || null;
}

export function setLocalActiveProvider(
  uid: string,
  providerId: ProviderId
): void {
  if (!VALID_PROVIDER_IDS.has(providerId)) {
    throw new Error(`Unsupported AI provider: ${String(providerId)}`);
  }
  const storageKey = makeActiveProviderStorageKey(uid);
  webSessionActiveProvider.set(storageKey, providerId);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(storageKey, providerId);
    }
  } catch {
    // Ignore storage quota/private mode errors
  }
  void mirrorPersistentValue(storageKey, providerId);
}

export function getStorageMode(): KeyStorageMode {
  if (isNativeIos()) return "ios_keychain";
  if (isNativeKeyStore()) return "android_keystore";
  return "session_memory";
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

export function sanitizeSecretString(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/(x-api-key|xi-api-key)[:=]\s*[A-Za-z0-9\-._~+/=]{8,}/gi, "$1: [REDACTED]")
    .replace(
      /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-or-v1-[0-9A-Za-z\-_]{12,}|sk-or-[0-9A-Za-z\-_]{12,}|sk-ant-[0-9A-Za-z\-_]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|pk_[0-9A-Za-z\-_]{12,}|hf_[0-9A-Za-z]{12,}|tgp_v1_[0-9A-Za-z\-_]{12,}|fw_[0-9A-Za-z\-_]{12,}|xi-[0-9A-Za-z\-_]{12,}|cf_[0-9A-Za-z\-_]{12,})\b/g,
      "[REDACTED_KEY]"
    )
    .trim()
    .slice(0, 260);
}

export interface SecretReadResult {
  value: string;
  status: KeystoreEntryStatus;
  errorMessage?: string;
}

async function readSecretDetailed(
  storageKey: string,
  slotId: string
): Promise<SecretReadResult> {
  if (isNativeKeyStore()) {
    const res = await SecureKeyStore.getItem({ key: storageKey });
    const status = (res?.status || (res?.value ? "ok" : "missing")) as KeystoreEntryStatus;
    if (status === "ok" && typeof res?.value === "string") {
      corruptedSlotStatusMap.delete(storageKey);
      return { value: res.value, status: "ok" };
    }
    if (
      status === "corrupted" ||
      status === "key_invalidated" ||
      status === "decryption_failed"
    ) {
      const errorMessage =
        res?.errorMessage ||
        `Credential in ${slotId} could not be decrypted (${status}).`;
      corruptedSlotStatusMap.set(storageKey, {
        slotId,
        status,
        errorMessage,
      });
      return { value: "", status, errorMessage };
    }
    corruptedSlotStatusMap.delete(storageKey);
    return { value: "", status: "missing" };
  }
  const value = webSessionKeys.get(storageKey) || "";
  return { value, status: value ? "ok" : "missing" };
}

async function readSecretByStorageKey(
  storageKey: string,
  slotId: string
): Promise<string> {
  const res = await readSecretDetailed(storageKey, slotId);
  return res.value;
}

async function writeSecretByStorageKey(
  storageKey: string,
  value: string,
  slotId: string
): Promise<void> {
  const trimmed = value.trim();
  if (!trimmed) {
    await removeSecretByStorageKey(storageKey);
    return;
  }
  corruptedSlotStatusMap.delete(storageKey);
  if (isNativeKeyStore()) {
    await SecureKeyStore.setItem({
      key: storageKey,
      value: trimmed,
      namespace: resolveNamespaceForSlot(slotId),
    });
  } else {
    webSessionKeys.set(storageKey, trimmed);
  }
}

async function removeSecretByStorageKey(storageKey: string): Promise<void> {
  corruptedSlotStatusMap.delete(storageKey);
  if (isNativeKeyStore()) {
    await SecureKeyStore.removeItem({ key: storageKey });
  } else {
    webSessionKeys.delete(storageKey);
  }
}

export async function getLocalApiKey(
  uid: string,
  providerId: ProviderId
): Promise<string> {
  return readSecretByStorageKey(makeApiKeyStorageKey(uid, providerId), providerId);
}

export async function setLocalApiKey(
  uid: string,
  providerId: ProviderId,
  apiKey: string
): Promise<void> {
  await writeSecretByStorageKey(
    makeApiKeyStorageKey(uid, providerId),
    apiKey,
    providerId
  );
}

export async function removeLocalApiKey(
  uid: string,
  providerId: ProviderId
): Promise<void> {
  await removeSecretByStorageKey(makeApiKeyStorageKey(uid, providerId));
}

function asLegacyProviderId(value: string): ProviderId | null {
  return value === "groq" || value === "openai" || value === "gemini"
    ? value
    : null;
}

export async function getScopedApiKey(
  uid: string,
  slotId: Exclude<QuotaSlotId, "voice_device"> | "cloudflare_api_token"
): Promise<string> {
  const legacyProvider = asLegacyProviderId(slotId);
  if (legacyProvider) {
    return getLocalApiKey(uid, legacyProvider);
  }
  return readSecretByStorageKey(makeScopedSecretKey(uid, slotId), slotId);
}

export async function readScopedApiKeyWithStatus(
  uid: string,
  slotId: Exclude<QuotaSlotId, "voice_device"> | "cloudflare_api_token"
): Promise<SecretReadResult> {
  const legacyProvider = asLegacyProviderId(slotId);
  const storageKey = legacyProvider
    ? makeApiKeyStorageKey(uid, legacyProvider)
    : makeScopedSecretKey(uid, slotId);
  return readSecretDetailed(storageKey, slotId);
}

export async function setScopedApiKey(
  uid: string,
  slotId: Exclude<QuotaSlotId, "voice_device"> | "cloudflare_api_token",
  apiKey: string
): Promise<void> {
  const legacyProvider = asLegacyProviderId(slotId);
  if (legacyProvider) {
    await setLocalApiKey(uid, legacyProvider, apiKey);
    return;
  }
  await writeSecretByStorageKey(makeScopedSecretKey(uid, slotId), apiKey, slotId);
}

export async function removeScopedApiKey(
  uid: string,
  slotId: Exclude<QuotaSlotId, "voice_device"> | "cloudflare_api_token"
): Promise<void> {
  const legacyProvider = asLegacyProviderId(slotId);
  if (legacyProvider) {
    await removeLocalApiKey(uid, legacyProvider);
    return;
  }
  await removeSecretByStorageKey(makeScopedSecretKey(uid, slotId));
}

function resolveLegacyMirrorKey(
  uid: string,
  instanceId: string,
  slotId: string
):
  | { kind: "provider"; providerId: ProviderId }
  | { kind: "scoped"; scopedId: "cloudflare_api_token" | "voice_elevenlabs" }
  | null {
  if (slotId !== "primary" && slotId !== "default") return null;
  if (instanceId === "groq" || instanceId === "openai" || instanceId === "gemini") {
    return { kind: "provider", providerId: instanceId };
  }
  if (instanceId === "cloudflare") {
    return { kind: "scoped", scopedId: "cloudflare_api_token" };
  }
  if (instanceId === "elevenlabs") {
    return { kind: "scoped", scopedId: "voice_elevenlabs" };
  }
  return null;
}

export async function readDirectUniversalSlotKeyWithStatus(
  uid: string,
  instanceId: string,
  slotId: string
): Promise<SecretReadResult> {
  const storageKey = makeUniversalSecretKey(uid, instanceId, slotId);
  return readSecretDetailed(storageKey, `uprov:${instanceId}:${slotId}`);
}

export async function readUniversalSlotKeyWithStatus(
  uid: string,
  instanceId: string,
  slotId: string
): Promise<SecretReadResult> {
  const res = await readDirectUniversalSlotKeyWithStatus(uid, instanceId, slotId);
  if (res.value || res.status !== "missing") {
    return res;
  }
  const mirror = resolveLegacyMirrorKey(uid, instanceId, slotId);
  if (mirror?.kind === "provider") {
    return readSecretDetailed(makeApiKeyStorageKey(uid, mirror.providerId), mirror.providerId);
  }
  if (mirror?.kind === "scoped") {
    return readSecretDetailed(makeScopedSecretKey(uid, mirror.scopedId), mirror.scopedId);
  }
  return res;
}

export async function getUniversalSlotKey(
  uid: string,
  instanceId: string,
  slotId: string
): Promise<string> {
  const res = await readUniversalSlotKeyWithStatus(uid, instanceId, slotId);
  return res.value;
}

export async function setUniversalSlotKey(
  uid: string,
  instanceId: string,
  slotId: string,
  apiKey: string
): Promise<void> {
  const storageKey = makeUniversalSecretKey(uid, instanceId, slotId);
  await writeSecretByStorageKey(storageKey, apiKey, `uprov:${instanceId}:${slotId}`);
  const mirror = resolveLegacyMirrorKey(uid, instanceId, slotId);
  if (mirror?.kind === "provider") {
    const existing = (await getLocalApiKey(uid, mirror.providerId)).trim();
    if (!existing) {
      await setLocalApiKey(uid, mirror.providerId, apiKey);
    }
  } else if (mirror?.kind === "scoped") {
    const existing = (await getScopedApiKey(uid, mirror.scopedId)).trim();
    if (!existing) {
      await setScopedApiKey(uid, mirror.scopedId, apiKey);
    }
  }
}

export async function removeUniversalSlotKey(
  uid: string,
  instanceId: string,
  slotId: string
): Promise<void> {
  await removeSecretByStorageKey(makeUniversalSecretKey(uid, instanceId, slotId));
  const mirror = resolveLegacyMirrorKey(uid, instanceId, slotId);
  if (mirror?.kind === "provider") {
    await removeLocalApiKey(uid, mirror.providerId);
  } else if (mirror?.kind === "scoped") {
    await removeScopedApiKey(uid, mirror.scopedId);
  }
}

export function getRecordedCorruptedSlotsForUid(uid: string): string[] {
  const safeUid = sanitizeSegment(uid);
  const out: string[] = [];
  for (const [storageKey, entry] of corruptedSlotStatusMap.entries()) {
    if (
      storageKey.startsWith(`jarvis_apikey_${safeUid}_`) ||
      storageKey.startsWith(`jarvis_slotkey_${safeUid}_`) ||
      storageKey.startsWith(`jarvis_uprov_${safeUid}_`)
    ) {
      out.push(entry.slotId);
    }
  }
  return out;
}

export async function getKeystoreDiagnostics(
  uid: string
): Promise<KeystoreDiagnosticsReport> {
  const storageMode = getStorageMode();
  const safeUid = sanitizeSegment(uid);

  // Actively probe known slots for this UID so any corrupted/invalidated entries are detected even before use
  const probeSlots: Array<
    Exclude<QuotaSlotId, "voice_device"> | "cloudflare_api_token"
  > = [
    "groq",
    "openai",
    "gemini_image_primary",
    "gemini_image_fallback_1",
    "gemini_image_fallback_2",
    "cloudflare_api_token",
    "voice_elevenlabs",
    "voice_openai",
  ];
  await Promise.all(probeSlots.map((slot) => readScopedApiKeyWithStatus(uid, slot)));

  const recordedCorrupted = getRecordedCorruptedSlotsForUid(uid);

  if (isNativeKeyStore()) {
    try {
      const native = await SecureKeyStore.getDiagnostics();
      const filterUid = (list?: string[]) =>
        (list || []).filter(
          (k) =>
            k.startsWith(`jarvis_apikey_${safeUid}_`) ||
            k.startsWith(`jarvis_slotkey_${safeUid}_`) ||
            k.startsWith(`jarvis_uprov_${safeUid}_`)
        );
      return {
        storageMode,
        keystoreReady: Boolean(native?.keystoreReady),
        totalEntries: Number(native?.totalEntries || 0),
        healthyCount: Number(native?.healthyCount || 0),
        corruptedKeys: filterUid(native?.corruptedKeys),
        keyInvalidatedKeys: filterUid(native?.keyInvalidatedKeys),
        persistentStateBytes: Number(native?.persistentStateBytes || 0),
        storageLocation:
          native?.storageLocation ||
          (isNativeIos() ? "ios_keychain_and_app_support" : "filesDir"),
        corruptedSlotsDetected: recordedCorrupted,
      };
    } catch {
      // Fallback below
    }
  }

  let sessionHealthy = 0;
  for (const key of webSessionKeys.keys()) {
    if (
      key.startsWith(`jarvis_apikey_${safeUid}_`) ||
      key.startsWith(`jarvis_slotkey_${safeUid}_`) ||
      key.startsWith(`jarvis_uprov_${safeUid}_`)
    ) {
      sessionHealthy += 1;
    }
  }

  return {
    storageMode,
    keystoreReady: !isNativeKeyStore(),
    totalEntries: sessionHealthy,
    healthyCount: sessionHealthy,
    corruptedKeys: [],
    keyInvalidatedKeys: [],
    persistentStateBytes: 0,
    storageLocation: isNativeKeyStore()
      ? isNativeIos()
        ? "ios_keychain_and_app_support"
        : "filesDir"
      : "session_memory",
    corruptedSlotsDetected: recordedCorrupted,
  };
}

export async function clearCorruptedKeySlot(
  uid: string,
  slotOrStorageKey: string
): Promise<void> {
  if (VALID_SECRET_SLOTS.has(slotOrStorageKey)) {
    await removeScopedApiKey(
      uid,
      slotOrStorageKey as Exclude<QuotaSlotId, "voice_device"> | "cloudflare_api_token"
    );
    return;
  }
  const safeUid = sanitizeSegment(uid);
  if (
    slotOrStorageKey.startsWith(`jarvis_apikey_${safeUid}_`) ||
    slotOrStorageKey.startsWith(`jarvis_slotkey_${safeUid}_`) ||
    slotOrStorageKey.startsWith(`jarvis_uprov_${safeUid}_`)
  ) {
    await removeSecretByStorageKey(slotOrStorageKey);
  }
}

export function clearUidSessionSecrets(uid: string): void {
  const safeUid = sanitizeSegment(uid);
  for (const key of Array.from(webSessionKeys.keys())) {
    if (
      key.startsWith(`jarvis_apikey_${safeUid}_`) ||
      key.startsWith(`jarvis_slotkey_${safeUid}_`) ||
      key.startsWith(`jarvis_uprov_${safeUid}_`) ||
      key.startsWith(`jarvis_searchkey_${safeUid}_`)
    ) {
      webSessionKeys.delete(key);
    }
  }
  for (const key of Array.from(corruptedSlotStatusMap.keys())) {
    if (
      key.startsWith(`jarvis_apikey_${safeUid}_`) ||
      key.startsWith(`jarvis_slotkey_${safeUid}_`) ||
      key.startsWith(`jarvis_uprov_${safeUid}_`) ||
      key.startsWith(`jarvis_searchkey_${safeUid}_`)
    ) {
      corruptedSlotStatusMap.delete(key);
    }
  }
}

export async function wipeUidKeystoreSecrets(
  uid: string,
  extraUniversalSlots?: Array<{ instanceId: string; slotId: string }>
): Promise<void> {
  clearUidSessionSecrets(uid);
  const allSlots: Array<
    Exclude<QuotaSlotId, "voice_device"> | "cloudflare_api_token"
  > = [
    "groq",
    "openai",
    "gemini",
    "gemini_image_primary",
    "gemini_image_fallback_1",
    "gemini_image_fallback_2",
    "cloudflare_api_token",
    "voice_gemini",
    "voice_elevenlabs",
    "voice_openai",
  ];
  await Promise.all([
    ...allSlots.map((slot) => removeScopedApiKey(uid, slot)),
    ...Array.from(VALID_BYOK_SEARCH_PROVIDERS).map((providerId) =>
      removeSearchProviderApiKey(uid, providerId)
    ),
    ...(extraUniversalSlots || []).map((entry) =>
      removeUniversalSlotKey(uid, entry.instanceId, entry.slotId)
    ),
  ]);
}

export function getLocalProviderPrefs(
  uid: string,
  providerId: ProviderId
): LocalProviderPrefs {
  const storageKey = makePrefsStorageKey(uid, providerId);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown> | null;
        if (parsed && typeof parsed === "object") {
          return {
            customEndpoint:
              typeof parsed.customEndpoint === "string"
                ? parsed.customEndpoint
                : undefined,
          };
        }
      }
    }
  } catch {
    // Fall back to in-memory prefs if localStorage is unavailable or malformed
  }
  return webSessionPrefs.get(storageKey) || {};
}

export function setLocalProviderPrefs(
  uid: string,
  providerId: ProviderId,
  prefs: LocalProviderPrefs
): void {
  const storageKey = makePrefsStorageKey(uid, providerId);
  const customEndpoint = prefs.customEndpoint?.trim() || undefined;
  const normalized: LocalProviderPrefs = customEndpoint
    ? { customEndpoint }
    : {};
  webSessionPrefs.set(storageKey, normalized);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      if (customEndpoint) {
        window.localStorage.setItem(storageKey, JSON.stringify(normalized));
      } else {
        window.localStorage.removeItem(storageKey);
      }
    }
  } catch {
    // Ignore localStorage quota/private mode errors
  }
  if (customEndpoint) {
    void mirrorPersistentValue(storageKey, JSON.stringify(normalized));
  } else {
    void removePersistentValueNative(storageKey);
  }
}
