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

export interface LocalProviderPrefs {
  model?: string;
  customEndpoint?: string;
}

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
        const parsed = JSON.parse(raw) as LocalProviderPrefs;
        return {
          model: typeof parsed.model === "string" ? parsed.model : undefined,
          customEndpoint:
            typeof parsed.customEndpoint === "string"
              ? parsed.customEndpoint
              : undefined,
        };
      }
    }
  } catch {
    // Fall back to in-memory prefs if localStorage is unavailable
  }
  return webSessionPrefs.get(storageKey) || {};
}

export function setLocalProviderPrefs(
  uid: string,
  providerId: ProviderId,
  prefs: LocalProviderPrefs
): void {
  const storageKey = makePrefsStorageKey(uid, providerId);
  const normalized: LocalProviderPrefs = {
    model: prefs.model?.trim() || undefined,
    customEndpoint: prefs.customEndpoint?.trim() || undefined,
  };
  webSessionPrefs.set(storageKey, normalized);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(storageKey, JSON.stringify(normalized));
    }
  } catch {
    // Ignore localStorage quota/private mode errors
  }
}
