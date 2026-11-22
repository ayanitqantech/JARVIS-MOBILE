import { Capacitor, registerPlugin } from "@capacitor/core";
import type { ProviderId } from "../types/jarvis";

interface SecureKeyStorePlugin {
  setItem(options: { key: string; value: string }): Promise<void>;
  getItem(options: { key: string }): Promise<{ value: string | null }>;
  removeItem(options: { key: string }): Promise<void>;
  clearAll(): Promise<void>;
}

const SecureKeyStore = registerPlugin<SecureKeyStorePlugin>("SecureKeyStore");

// Browser preview fallback: API keys stay strictly in-memory for the active tab session.
const webSessionKeys = new Map<string, string>();
const webSessionPrefs = new Map<string, LocalProviderPrefs>();
const webSessionActiveProvider = new Map<string, ProviderId>();

export interface LocalProviderPrefs {
  customEndpoint?: string;
}

const VALID_PROVIDER_IDS: ReadonlySet<ProviderId> = new Set([
  "groq",
  "openai",
  "gemini",
]);

const STORAGE_KEY_SAFE_CHARS = /[^a-zA-Z0-9_.:-]/g;

function sanitizeSegment(raw: string): string {
  return raw.replace(STORAGE_KEY_SAFE_CHARS, "_").slice(0, 80) || "anon";
}

function makeApiKeyStorageKey(uid: string, providerId: ProviderId): string {
  return `jarvis_apikey_${sanitizeSegment(uid)}_${providerId}`;
}

function makePrefsStorageKey(uid: string, providerId: ProviderId): string {
  return `jarvis_provider_prefs_${sanitizeSegment(uid)}_${providerId}`;
}

function makeActiveProviderStorageKey(uid: string): string {
  return `jarvis_active_provider_${sanitizeSegment(uid)}`;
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
}

export function getStorageMode(): "android_keystore" | "session_memory" {
  return Capacitor.isNativePlatform() ? "android_keystore" : "session_memory";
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
    .replace(
      /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-[0-9A-Za-z\-_]{12,})\b/g,
      "[REDACTED_KEY]"
    )
    .trim()
    .slice(0, 260);
}

export async function getLocalApiKey(
  uid: string,
  providerId: ProviderId
): Promise<string> {
  const storageKey = makeApiKeyStorageKey(uid, providerId);
  if (Capacitor.isNativePlatform()) {
    const res = await SecureKeyStore.getItem({ key: storageKey });
    return typeof res?.value === "string" ? res.value : "";
  }
  return webSessionKeys.get(storageKey) || "";
}

export async function setLocalApiKey(
  uid: string,
  providerId: ProviderId,
  apiKey: string
): Promise<void> {
  const storageKey = makeApiKeyStorageKey(uid, providerId);
  const trimmed = apiKey.trim();
  if (!trimmed) {
    await removeLocalApiKey(uid, providerId);
    return;
  }

  if (Capacitor.isNativePlatform()) {
    await SecureKeyStore.setItem({ key: storageKey, value: trimmed });
  } else {
    webSessionKeys.set(storageKey, trimmed);
  }
}

export async function removeLocalApiKey(
  uid: string,
  providerId: ProviderId
): Promise<void> {
  const storageKey = makeApiKeyStorageKey(uid, providerId);
  if (Capacitor.isNativePlatform()) {
    await SecureKeyStore.removeItem({ key: storageKey });
  } else {
    webSessionKeys.delete(storageKey);
  }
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
}
