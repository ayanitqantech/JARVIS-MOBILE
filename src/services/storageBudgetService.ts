import type { GeneratedMediaItem, StorageUsageReport } from "../types/jarvis";
import {
  byteLengthUtf8,
  measureAccountBucketBytes,
} from "./localAccountStore";
import {
  clearAllInMemoryMediaCache,
  clearUidMediaStore,
  getMediaStoreUsageSync,
  listGeneratedMediaSync,
  saveGeneratedMediaRecord,
} from "./mediaStore";
import { listMemories } from "./memoryService";
import { sanitizeSegment } from "./secureKeyStorage";

export async function addTempMediaItem(
  uid: string,
  item: GeneratedMediaItem
): Promise<GeneratedMediaItem[]> {
  return await saveGeneratedMediaRecord(uid, item);
}

export function listTempMediaItems(uid: string): GeneratedMediaItem[] {
  return listGeneratedMediaSync(uid);
}

export async function clearTempMediaItems(uid: string): Promise<void> {
  await clearUidMediaStore(uid);
}

export function clearAllTempMedia(): void {
  clearAllInMemoryMediaCache();
}

function measureModelCacheBytes(uid: string): number {
  let total = 0;
  const safeUid = sanitizeSegment(uid);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (
          key &&
          (key.startsWith(`jarvis_model_cache_v1:${safeUid}:`) ||
            key.startsWith(`jarvis_model_cache_v1_${safeUid}_`))
        ) {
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
  const mediaUsage = getMediaStoreUsageSync(uid);
  const tempMediaBytes = mediaUsage.mediaBytes + mediaUsage.attachmentBytes;

  return {
    uid,
    memoriesBytes,
    memoriesCount: memories.length,
    instructionsBytes,
    preferencesAndQuotaBytes,
    modelCacheBytes,
    backupMetadataBytes,
    tempMediaBytes,
    tempMediaCount: mediaUsage.mediaCount + mediaUsage.attachmentCount,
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
