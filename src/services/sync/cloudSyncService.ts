import {
  collection,
  getDocs,
  limit,
  query,
  where,
} from "firebase/firestore";
import { db } from "../firebaseClient";
import {
  listPendingSyncOperations,
  removeSyncOperation,
  upsertLocalConversation,
} from "../storage/sqliteStore";
import {
  createUserThread,
  deleteUserThread,
  updateThreadTitle,
} from "../userDataRepository";

export interface CloudSyncState {
  enabled: boolean;
  lastSyncedAtMs: number | null;
  lastError: string | null;
  syncing: boolean;
}

const SYNC_ENABLED_KEY_PREFIX = "jarvis_cloud_sync_enabled_";
const LAST_SYNC_KEY_PREFIX = "jarvis_cloud_sync_last_";

export function isCloudSyncEnabled(uid: string): boolean {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(`${SYNC_ENABLED_KEY_PREFIX}${uid}`) === "1";
    }
  } catch {
    // ignore storage restriction
  }
  return false;
}

export function setCloudSyncEnabled(uid: string, enabled: boolean): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(
        `${SYNC_ENABLED_KEY_PREFIX}${uid}`,
        enabled ? "1" : "0"
      );
    }
  } catch {
    // ignore storage restriction
  }
}

export function getLastCloudSyncMs(uid: string): number | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(`${LAST_SYNC_KEY_PREFIX}${uid}`);
      const num = raw ? Number(raw) : NaN;
      return Number.isFinite(num) && num > 0 ? num : null;
    }
  } catch {
    // ignore
  }
  return null;
}

function setLastCloudSyncMs(uid: string, ts: number): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(`${LAST_SYNC_KEY_PREFIX}${uid}`, String(ts));
    }
  } catch {
    // ignore
  }
}

/**
 * Quota-bounded, opt-in incremental cloud sync between local durable storage
 * and Firestore (strictly isolated per UID; never syncs API keys or secrets).
 */
export async function runIncrementalCloudSync(uid: string): Promise<{
  pushed: number;
  pulled: number;
  skipped: boolean;
  error?: string;
}> {
  if (!isCloudSyncEnabled(uid)) {
    return { pushed: 0, pulled: 0, skipped: true };
  }

  let pushed = 0;
  let pulled = 0;

  try {
    // 1. Push pending offline queue operations (bounded to <= 25 per cycle)
    const pending = (await listPendingSyncOperations(uid)).slice(0, 25);
    for (const op of pending) {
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
        }
        await removeSyncOperation(uid, op.id);
      } catch {
        // Leave in queue for next retry cycle
      }
    }

    // 2. Pull bounded remote thread headers (quota-safe limit 50)
    const threadsQ = query(
      collection(db, "users", uid, "threads"),
      where("ownerId", "==", uid),
      limit(50)
    );
    const snap = await getDocs(threadsQ);
    for (const d of snap.docs) {
      const data = d.data();
      const updatedAt =
        data.updatedAt && typeof data.updatedAt.toMillis === "function"
          ? data.updatedAt.toMillis()
          : Date.now();
      await upsertLocalConversation(uid, {
        id: d.id,
        title: String(data.title || "New Chat"),
        updatedAtMs: updatedAt,
      });
      pulled += 1;
    }

    setLastCloudSyncMs(uid, Date.now());
    return { pushed, pulled, skipped: false };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Cloud sync failed temporarily.";
    return { pushed, pulled, skipped: false, error: msg };
  }
}
