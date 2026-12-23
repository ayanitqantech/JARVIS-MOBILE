import type {
  CloudSyncStateKind,
  CloudSyncStatusSnapshot,
  LocalMemoryItem,
} from "../../types/jarvis";
import {
  getCustomInstructions,
  saveCustomInstructions,
} from "../customInstructionsService";
import {
  getVoiceApiSettings,
  saveVoiceApiSettings,
} from "../localAccountStore";
import {
  listMemories,
  replaceAllMemoriesForRestore,
} from "../memoryService";
import { getActiveCloudStoragePolicy } from "../platform/platformConfigService";
import {
  enqueueSyncOperation,
  listPendingSyncOperations,
  removeSyncOperation,
  upsertLocalConversation,
  upsertLocalMessage,
  type SyncQueueItem,
} from "../storage/sqliteStore";
import {
  createUserThread,
  deleteUserMemoryDoc,
  deleteUserThread,
  getUserInstructionsFromCloud,
  getUserVoiceSettingFromCloud,
  listThreadMessagesOnce,
  listUserMemoriesFromCloud,
  listUserThreadsOnce,
  updateThreadTitle,
  upsertUserInstructionsDoc,
  upsertUserMemoryDoc,
  upsertUserVoiceSettingDoc,
} from "../userDataRepository";
import {
  DAY_MS,
  getLastRetentionCleanupMs,
  getLastRetentionRemovedCount,
  runIdempotentRetentionCleanup,
} from "./cloudRetentionService";
import { getActiveRetentionPolicy } from "../platform/platformConfigService";

export interface CloudSyncState {
  enabled: boolean;
  lastSyncedAtMs: number | null;
  lastError: string | null;
  syncing: boolean;
}

export interface VersionedSyncRecord {
  id: string;
  version: number;
  updatedAtMs: number;
  deleted?: boolean;
}

const SYNC_ENABLED_KEY_PREFIX = "jarvis_cloud_sync_enabled_";
const LAST_SYNC_KEY_PREFIX = "jarvis_cloud_sync_last_";
const LAST_RESTORE_KEY_PREFIX = "jarvis_cloud_sync_restore_";
const LAST_ERROR_KEY_PREFIX = "jarvis_cloud_sync_error_";
const LAST_STATE_KEY_PREFIX = "jarvis_cloud_sync_state_";

const memSyncFlags = new Map<string, string>();
const activeSyncLocks = new Set<string>();

function readLs(key: string): string | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const val = window.localStorage.getItem(key);
      if (val !== null) return val;
    }
  } catch {
    // ignore storage restrictions
  }
  return memSyncFlags.get(key) ?? null;
}

function writeLs(key: string, value: string): void {
  memSyncFlags.set(key, value);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage restrictions
  }
}

function removeLs(key: string): void {
  memSyncFlags.delete(key);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export function isDeviceOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  if (typeof navigator.onLine === "boolean") return navigator.onLine;
  return true;
}

/**
 * Returns whether cloud sync is enabled for the user.
 * Respects explicit opt-out ("0") and opt-in ("1").
 * When unset and `isAuthenticatedNonAnonymous` is passed as true, defaults to enabled.
 */
export function isCloudSyncEnabled(
  uid: string,
  options?: { isAuthenticatedNonAnonymous?: boolean }
): boolean {
  const raw = readLs(`${SYNC_ENABLED_KEY_PREFIX}${uid}`);
  if (raw === "1") return true;
  if (raw === "0") return false;
  return Boolean(options?.isAuthenticatedNonAnonymous);
}

export function setCloudSyncEnabled(uid: string, enabled: boolean): void {
  writeLs(`${SYNC_ENABLED_KEY_PREFIX}${uid}`, enabled ? "1" : "0");
}

export function getLastCloudSyncMs(uid: string): number | null {
  const raw = readLs(`${LAST_SYNC_KEY_PREFIX}${uid}`);
  const num = raw ? Number(raw) : NaN;
  return Number.isFinite(num) && num > 0 ? num : null;
}

function setLastCloudSyncMs(uid: string, ts: number): void {
  writeLs(`${LAST_SYNC_KEY_PREFIX}${uid}`, String(ts));
}

export function getLastCloudRestoreMs(uid: string): number | null {
  const raw = readLs(`${LAST_RESTORE_KEY_PREFIX}${uid}`);
  const num = raw ? Number(raw) : NaN;
  return Number.isFinite(num) && num > 0 ? num : null;
}

function setLastCloudRestoreMs(uid: string, ts: number): void {
  writeLs(`${LAST_RESTORE_KEY_PREFIX}${uid}`, String(ts));
}

export function getLastCloudSyncError(uid: string): string | null {
  const raw = readLs(`${LAST_ERROR_KEY_PREFIX}${uid}`);
  return raw && raw.trim() ? raw : null;
}

function setLastCloudSyncError(uid: string, err: string | null): void {
  if (err && err.trim()) {
    writeLs(`${LAST_ERROR_KEY_PREFIX}${uid}`, err.trim().slice(0, 240));
  } else {
    removeLs(`${LAST_ERROR_KEY_PREFIX}${uid}`);
  }
}

function setPersistedSyncState(uid: string, state: CloudSyncStateKind): void {
  writeLs(`${LAST_STATE_KEY_PREFIX}${uid}`, state);
}

function getPersistedSyncState(uid: string): CloudSyncStateKind {
  const raw = readLs(`${LAST_STATE_KEY_PREFIX}${uid}`);
  if (
    raw === "idle" ||
    raw === "syncing" ||
    raw === "synced" ||
    raw === "offline" ||
    raw === "error"
  ) {
    return raw;
  }
  return "idle";
}

/**
 * Deterministic Last-Write-Wins + version tie-breaker conflict resolver.
 * Never silently discards newer writes or higher versions.
 */
export function resolveVersionedConflict<T extends VersionedSyncRecord>(
  local: T | null | undefined,
  remote: T | null | undefined
): { winner: T | null; source: "local" | "remote" | "none" } {
  if (!local && !remote) return { winner: null, source: "none" };
  if (local && !remote) return { winner: local, source: "local" };
  if (!local && remote) return { winner: remote, source: "remote" };

  const l = local as T;
  const r = remote as T;

  // 1. Higher version wins
  const lv = Number.isFinite(l.version) ? l.version : 1;
  const rv = Number.isFinite(r.version) ? r.version : 1;
  if (rv > lv) return { winner: r, source: "remote" };
  if (lv > rv) return { winner: l, source: "local" };

  // 2. Newer timestamp wins
  const lt = Number.isFinite(l.updatedAtMs) ? l.updatedAtMs : 0;
  const rt = Number.isFinite(r.updatedAtMs) ? r.updatedAtMs : 0;
  if (rt > lt) return { winner: r, source: "remote" };
  if (lt > rt) return { winner: l, source: "local" };

  // 3. Deterministic tie-breaker: delete wins over upsert at exact same version & timestamp
  if (Boolean(r.deleted) !== Boolean(l.deleted)) {
    return r.deleted ? { winner: r, source: "remote" } : { winner: l, source: "local" };
  }

  // 4. Final stable tie-breaker: remote wins on exact tie for cross-device convergence
  return { winner: r, source: "remote" };
}

/**
 * Deduplicates pending sync queue operations per `entityType:entityId`,
 * keeping only the latest operation while returning dropped duplicate IDs
 * so they can be purged cleanly from the offline queue.
 */
export function dedupePendingOperations<
  T extends Pick<SyncQueueItem, "id" | "entityType" | "entityId" | "createdAtMs">
>(ops: T[]): { kept: T[]; droppedIds: string[] } {
  const latestByKey = new Map<string, T>();
  const droppedIds: string[] = [];

  for (const op of ops) {
    const key = `${op.entityType}:${op.entityId}`;
    const existing = latestByKey.get(key);
    if (!existing) {
      latestByKey.set(key, op);
      continue;
    }
    if (op.createdAtMs >= existing.createdAtMs) {
      droppedIds.push(existing.id);
      latestByKey.set(key, op);
    } else {
      droppedIds.push(op.id);
    }
  }

  const kept = Array.from(latestByKey.values()).sort(
    (a, b) => a.createdAtMs - b.createdAtMs
  );
  return { kept, droppedIds };
}

export async function getCloudSyncStatus(
  uid: string,
  options?: { isAuthenticatedNonAnonymous?: boolean }
): Promise<CloudSyncStatusSnapshot> {
  let pendingOperations = 0;
  try {
    pendingOperations = (await listPendingSyncOperations(uid)).length;
  } catch {
    pendingOperations = 0;
  }

  const enabled = isCloudSyncEnabled(uid, options);
  const online = isDeviceOnline();
  let state: CloudSyncStateKind = activeSyncLocks.has(uid)
    ? "syncing"
    : !online
      ? "offline"
      : getPersistedSyncState(uid);

  if (!enabled && state === "synced") {
    state = "idle";
  }

  return {
    state,
    enabled,
    lastSyncedAtMs: getLastCloudSyncMs(uid),
    lastRestoreAtMs: getLastCloudRestoreMs(uid),
    lastCleanupAtMs: getLastRetentionCleanupMs(uid),
    pendingOperations,
    expiredRemovedCount: getLastRetentionRemovedCount(uid),
    lastError: getLastCloudSyncError(uid),
  };
}

export async function queueOfflineSyncChange(
  uid: string,
  entityType: SyncQueueItem["entityType"],
  entityId: string,
  operation: SyncQueueItem["operation"],
  payload: unknown
): Promise<void> {
  await enqueueSyncOperation({
    uid,
    entityType,
    entityId,
    operation,
    payloadJson: JSON.stringify(payload ?? {}),
  });
}

/**
 * Restores a user's cloud-stored personal data after reinstall or login on a new device.
 * Restores lifetime collections (memories, instructions, voice settings) plus
 * active (non-expired) chat threads & messages within the retention window.
 */
export async function restoreCloudAccountData(
  uid: string,
  options?: { maxThreads?: number; maxMessagesPerThread?: number }
): Promise<{
  restoredThreads: number;
  restoredMessages: number;
  restoredMemories: number;
  restoredInstructions: boolean;
  restoredVoiceSettings: boolean;
  skippedOffline: boolean;
  error?: string;
}> {
  if (!isDeviceOnline()) {
    setPersistedSyncState(uid, "offline");
    return {
      restoredThreads: 0,
      restoredMessages: 0,
      restoredMemories: 0,
      restoredInstructions: false,
      restoredVoiceSettings: false,
      skippedOffline: true,
    };
  }

  const retention = getActiveRetentionPolicy();
  const chatCutoffMs = Date.now() - Math.max(1, retention.chatHistoryDays || 30) * DAY_MS;

  let restoredThreads = 0;
  let restoredMessages = 0;
  let restoredMemories = 0;
  let restoredInstructions = false;
  let restoredVoiceSettings = false;

  try {
    // 1. Restore lifetime memories with deterministic merge
    const remoteMemories = await listUserMemoriesFromCloud(uid, 100);
    const localMemories = listMemories(uid);
    const localMap = new Map(localMemories.map((m) => [m.id, m]));
    const mergedMemories: LocalMemoryItem[] = [];
    const seen = new Set<string>();

    for (const remote of remoteMemories) {
      seen.add(remote.id);
      const local = localMap.get(remote.id);
      const resolved = resolveVersionedConflict(
        local
          ? { id: local.id, version: 1, updatedAtMs: local.updatedAtMs, item: local }
          : null,
        {
          id: remote.id,
          version: remote.version,
          updatedAtMs: remote.updatedAtMs,
          item: null,
        }
      );
      if (resolved.source === "local" && local) {
        mergedMemories.push(local);
      } else {
        mergedMemories.push({
          id: remote.id,
          uid,
          category: remote.category,
          content: remote.content,
          keywords: [],
          source: remote.source,
          pinned: remote.pinned,
          createdAtMs: remote.updatedAtMs,
          updatedAtMs: remote.updatedAtMs,
          expiresAtMs: null, // Lifetime retention
        });
        restoredMemories += 1;
      }
    }
    for (const local of localMemories) {
      if (!seen.has(local.id)) mergedMemories.push(local);
    }
    if (remoteMemories.length > 0) {
      replaceAllMemoriesForRestore(uid, mergedMemories);
    }

    // 2. Restore lifetime custom instructions if newer
    const remoteInstr = await getUserInstructionsFromCloud(uid);
    if (remoteInstr) {
      const localInstr = getCustomInstructions(uid);
      const resolved = resolveVersionedConflict(
        { id: "default", version: 1, updatedAtMs: localInstr.updatedAtMs },
        { id: "default", version: remoteInstr.version, updatedAtMs: remoteInstr.updatedAtMs }
      );
      if (resolved.source === "remote") {
        saveCustomInstructions(uid, {
          personaTone: remoteInstr.personaTone,
          responseStyle: remoteInstr.responseStyle,
          alwaysFollowRules: remoteInstr.alwaysFollowRules,
          avoidRules: remoteInstr.avoidRules,
          includeInChat: remoteInstr.includeInChat,
          includeInVoice: remoteInstr.includeInVoice,
        });
        restoredInstructions = true;
      }
    }

    // 3. Restore lifetime voice settings
    const remoteVoice = await getUserVoiceSettingFromCloud(uid);
    if (remoteVoice) {
      saveVoiceApiSettings(uid, {
        providerId: remoteVoice.providerId as ReturnType<typeof getVoiceApiSettings>["providerId"],
        voiceOptionId: remoteVoice.voiceOptionId,
        speechRate: remoteVoice.speechRate,
        fallbackToDevice: remoteVoice.fallbackToDevice,
        preferNativeVoiceModeAudio: remoteVoice.preferNativeVoiceModeAudio,
      });
      restoredVoiceSettings = true;
    }

    // 4. Restore active (non-expired) chat threads and messages
    const maxThreads = Math.min(Math.max(options?.maxThreads ?? 25, 1), 50);
    const maxMessages = Math.min(Math.max(options?.maxMessagesPerThread ?? 60, 1), 100);
    const threads = await listUserThreadsOnce(uid, maxThreads);

    for (const thread of threads) {
      if (thread.updatedAtMs > 0 && thread.updatedAtMs <= chatCutoffMs) {
        continue; // Skip expired 30+ day threads
      }
      await upsertLocalConversation(uid, thread);
      restoredThreads += 1;

      const msgs = await listThreadMessagesOnce(uid, thread.id, maxMessages);
      for (const msg of msgs) {
        if (msg.createdAtMs > 0 && msg.createdAtMs <= chatCutoffMs) continue;
        await upsertLocalMessage(
          uid,
          thread.id,
          {
            id: msg.id,
            role: msg.role,
            content: msg.content,
            timestamp: msg.timestamp,
          },
          msg.createdAtMs
        );
        restoredMessages += 1;
      }
    }

    const now = Date.now();
    setLastCloudRestoreMs(uid, now);
    setLastCloudSyncMs(uid, now);
    setLastCloudSyncError(uid, null);
    setPersistedSyncState(uid, "synced");

    return {
      restoredThreads,
      restoredMessages,
      restoredMemories,
      restoredInstructions,
      restoredVoiceSettings,
      skippedOffline: false,
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Unable to restore cloud data right now.";
    setLastCloudSyncError(uid, msg);
    setPersistedSyncState(uid, "error");
    return {
      restoredThreads,
      restoredMessages,
      restoredMemories,
      restoredInstructions,
      restoredVoiceSettings,
      skippedOffline: false,
      error: msg,
    };
  }
}

/**
 * Quota-bounded incremental cloud sync between local durable storage
 * and Firestore (strictly isolated per UID; never syncs API keys or secrets).
 */
export async function runIncrementalCloudSync(
  uid: string,
  options?: {
    force?: boolean;
    isAuthenticatedNonAnonymous?: boolean;
    skipCleanup?: boolean;
    includeLifetimePush?: boolean;
  }
): Promise<{
  pushed: number;
  pulled: number;
  deduped: number;
  cleanedExpired: number;
  skipped: boolean;
  offline?: boolean;
  error?: string;
}> {
  const storagePolicy = getActiveCloudStoragePolicy();
  if (!options?.force && !storagePolicy.syncEnabled) {
    return { pushed: 0, pulled: 0, deduped: 0, cleanedExpired: 0, skipped: true };
  }

  if (
    !options?.force &&
    !isCloudSyncEnabled(uid, {
      isAuthenticatedNonAnonymous: options?.isAuthenticatedNonAnonymous,
    })
  ) {
    return { pushed: 0, pulled: 0, deduped: 0, cleanedExpired: 0, skipped: true };
  }

  if (!isDeviceOnline()) {
    setPersistedSyncState(uid, "offline");
    return {
      pushed: 0,
      pulled: 0,
      deduped: 0,
      cleanedExpired: 0,
      skipped: true,
      offline: true,
    };
  }

  if (activeSyncLocks.has(uid)) {
    return { pushed: 0, pulled: 0, deduped: 0, cleanedExpired: 0, skipped: true };
  }

  activeSyncLocks.add(uid);
  setPersistedSyncState(uid, "syncing");

  let pushed = 0;
  let pulled = 0;
  let deduped = 0;
  let cleanedExpired = 0;

  try {
    const batchSize = Math.min(Math.max(storagePolicy.syncBatchSize || 25, 1), 50);

    // 1. Deduplicate and push pending offline queue operations (bounded batch)
    const rawPending = await listPendingSyncOperations(uid);
    const { kept, droppedIds } = dedupePendingOperations(rawPending);
    deduped = droppedIds.length;
    for (const dropId of droppedIds) {
      await removeSyncOperation(uid, dropId).catch(() => undefined);
    }

    for (const op of kept.slice(0, batchSize)) {
      try {
        if (op.entityType === "thread") {
          if (op.operation === "delete") {
            await deleteUserThread(uid, op.entityId);
          } else {
            const payload = JSON.parse(op.payloadJson) as { title?: string };
            try {
              await updateThreadTitle(uid, op.entityId, payload.title || "New Chat");
            } catch {
              await createUserThread(uid, op.entityId, payload.title || "New Chat");
            }
          }
          pushed += 1;
        } else if (op.entityType === "saved_item" && op.operation === "delete") {
          await deleteUserMemoryDoc(uid, op.entityId).catch(() => undefined);
          pushed += 1;
        }
        await removeSyncOperation(uid, op.id);
      } catch {
        // Leave failed operation in queue for next retry cycle
      }
    }

    // 2. Optionally push lifetime personal memory, instructions, & voice settings
    if (options?.includeLifetimePush) {
      const localMems = listMemories(uid).slice(0, 30);
      for (const item of localMems) {
        try {
          await upsertUserMemoryDoc(uid, item, 1);
          pushed += 1;
        } catch {
          // Skip sensitive/failed items without blocking sync
        }
      }

      try {
        const localInstr = getCustomInstructions(uid);
        if (localInstr.updatedAtMs > 0) {
          await upsertUserInstructionsDoc(uid, localInstr, 1);
          pushed += 1;
        }
      } catch {
        // ignore secret validation rejections
      }

      try {
        const localVoice = getVoiceApiSettings(uid);
        await upsertUserVoiceSettingDoc(uid, localVoice, 1);
        pushed += 1;
      } catch {
        // ignore
      }
    }

    // 3. Pull bounded remote thread headers (quota-safe limit <= 50)
    const threads = await listUserThreadsOnce(uid, Math.min(batchSize * 2, 50));
    const retention = getActiveRetentionPolicy();
    const chatCutoffMs = Date.now() - Math.max(1, retention.chatHistoryDays || 30) * DAY_MS;

    for (const thread of threads) {
      if (thread.updatedAtMs > 0 && thread.updatedAtMs <= chatCutoffMs) {
        continue;
      }
      await upsertLocalConversation(uid, thread);
      pulled += 1;
    }

    // 4. Run idempotent retention cleanup (throttled to 12h unless forced elsewhere)
    if (!options?.skipCleanup) {
      const cleanupRes = await runIdempotentRetentionCleanup({
        uid,
        policy: retention,
      });
      cleanedExpired = cleanupRes.totalRemoved;
    }

    setLastCloudSyncMs(uid, Date.now());
    setLastCloudSyncError(uid, null);
    setPersistedSyncState(uid, "synced");

    return { pushed, pulled, deduped, cleanedExpired, skipped: false };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Cloud sync failed temporarily.";
    setLastCloudSyncError(uid, msg);
    setPersistedSyncState(uid, isDeviceOnline() ? "error" : "offline");
    return {
      pushed,
      pulled,
      deduped,
      cleanedExpired,
      skipped: false,
      error: msg,
    };
  } finally {
    activeSyncLocks.delete(uid);
  }
}
