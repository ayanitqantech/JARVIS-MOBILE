import type { GeneratedMediaItem, StorageUsageReport } from "../types/jarvis";
import {
  byteLengthUtf8,
  getImageFileSettings,
  measureAccountBucketBytes,
} from "./localAccountStore";
import { listMemories } from "./memoryService";
import { sanitizeSegment } from "./secureKeyStorage";

// Ephemeral in-memory temporary media cache per UID (never written to Firestore or permanent storage unless explicitly saved by user)
const tempMediaByUid = new Map<string, GeneratedMediaItem[]>();
const MAX_TEMP_MEDIA_BYTES = 4 * 1024 * 1024; // 4 MB cap for budget Android memory protection

export function addTempMediaItem(
  uid: string,
  item: GeneratedMediaItem
): GeneratedMediaItem[] {
  const maxItems = getImageFileSettings(uid).maxTempMediaItems;
  const current = tempMediaByUid.get(uid) || [];
  let next = [item, ...current.filter((m) => m.id !== item.id)];

  while (next.length > maxItems) {
    next.pop();
  }

  let totalBytes = next.reduce((acc, m) => acc + byteLengthUtf8(m.dataUrl), 0);
  while (next.length > 1 && totalBytes > MAX_TEMP_MEDIA_BYTES) {
    next.pop();
    totalBytes = next.reduce((acc, m) => acc + byteLengthUtf8(m.dataUrl), 0);
  }

  tempMediaByUid.set(uid, next);
  return next;
}

export function listTempMediaItems(uid: string): GeneratedMediaItem[] {
  return tempMediaByUid.get(uid) || [];
}

export function clearTempMediaItems(uid: string): void {
  tempMediaByUid.delete(uid);
}

export function clearAllTempMedia(): void {
  tempMediaByUid.clear();
}

function measureModelCacheBytes(uid: string): number {
  let total = 0;
  const safeUid = sanitizeSegment(uid);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.startsWith(`jarvis_model_cache_v1:${safeUid}:`)) {
          const val = window.localStorage.getItem(key) || "";
          total += byteLengthUtf8(val);
        }
      }
    }
  } catch {
    // ignore
  }
  return total;
}

export function getStorageUsageReport(uid: string): StorageUsageReport {
  const memories = listMemories(uid);
  const memoriesBytes = measureAccountBucketBytes(uid, "memories");
  const instructionsBytes = measureAccountBucketBytes(uid, "instructions");
  const preferencesAndQuotaBytes =
    measureAccountBucketBytes(uid, "neural_settings") +
    measureAccountBucketBytes(uid, "memory_limits") +
    measureAccountBucketBytes(uid, "voice_settings") +
    measureAccountBucketBytes(uid, "image_file_settings") +
    measureAccountBucketBytes(uid, "image_slots_meta") +
    measureAccountBucketBytes(uid, "quota_states");
  const modelCacheBytes = measureModelCacheBytes(uid);
  const backupMetadataBytes = measureAccountBucketBytes(uid, "backup_history");
  const tempItems = listTempMediaItems(uid);
  const tempMediaBytes = tempItems.reduce(
    (sum, item) => sum + byteLengthUtf8(item.dataUrl),
    0
  );

  return {
    uid,
    memoriesBytes,
    memoriesCount: memories.length,
    instructionsBytes,
    preferencesAndQuotaBytes,
    modelCacheBytes,
    backupMetadataBytes,
    tempMediaBytes,
    tempMediaCount: tempItems.length,
    totalBytes:
      memoriesBytes +
      instructionsBytes +
      preferencesAndQuotaBytes +
      modelCacheBytes +
      backupMetadataBytes +
      tempMediaBytes,
  };
}

export function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
