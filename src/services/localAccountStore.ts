import {
  DEFAULT_IMAGE_FILE_SETTINGS,
  DEFAULT_MEMORY_LIMITS,
  DEFAULT_NEURAL_SETTINGS,
  DEFAULT_VOICE_API_SETTINGS,
} from "../constants/jarvisDefaults";
import type {
  BackupMetadataRecord,
  ImageFileSettings,
  ImageGenSlotId,
  MemoryLimitsConfig,
  NeuralSettings,
  SignOutRetentionPolicy,
  VoiceApiSettings,
} from "../types/jarvis";
import { sanitizeSegment } from "./secureKeyStorage";

export type AccountBucket =
  | "memories"
  | "instructions"
  | "neural_settings"
  | "memory_limits"
  | "voice_settings"
  | "image_file_settings"
  | "image_slots_meta"
  | "quota_states"
  | "backup_history";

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

export function getImageFileSettings(uid: string): ImageFileSettings {
  const stored = readAccountJson<Partial<ImageFileSettings>>(
    uid,
    "image_file_settings",
    {}
  );
  return {
    ...DEFAULT_IMAGE_FILE_SETTINGS,
    ...stored,
    maxTempMediaItems: Math.min(
      Math.max(Number(stored.maxTempMediaItems) || DEFAULT_IMAGE_FILE_SETTINGS.maxTempMediaItems, 2),
      20
    ),
  };
}

export function saveImageFileSettings(
  uid: string,
  patch: Partial<ImageFileSettings>
): ImageFileSettings {
  const next = { ...getImageFileSettings(uid), ...patch };
  writeAccountJson(uid, "image_file_settings", next);
  return next;
}

export interface StoredImageSlotMeta {
  enabled: boolean;
  projectHint: string;
}

export function getImageSlotsMeta(
  uid: string
): Record<ImageGenSlotId, StoredImageSlotMeta> {
  const stored = readAccountJson<Partial<Record<ImageGenSlotId, StoredImageSlotMeta>>>(
    uid,
    "image_slots_meta",
    {}
  );
  return {
    gemini_image_primary: stored.gemini_image_primary || {
      enabled: true,
      projectHint: "",
    },
    gemini_image_fallback_1: stored.gemini_image_fallback_1 || {
      enabled: true,
      projectHint: "",
    },
    gemini_image_fallback_2: stored.gemini_image_fallback_2 || {
      enabled: true,
      projectHint: "",
    },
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
  ];
  for (const bucket of buckets) {
    removeAccountBucket(uid, bucket);
  }
  const safeUid = sanitizeSegment(uid);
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
