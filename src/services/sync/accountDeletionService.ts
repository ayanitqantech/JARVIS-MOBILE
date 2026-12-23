import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  where,
  writeBatch,
} from "firebase/firestore";
import type { AccountDeletionReport } from "../../types/jarvis";
import { deleteCurrentAuthAccount } from "../authRepository";
import { db } from "../firebaseClient";
import { wipeUidAccountData } from "../localAccountStore";
import { wipeUidKeystoreSecrets } from "../secureKeyStorage";
import { clearAllDurableLocalData } from "../storage/sqliteStore";
import { clearTempMediaItems } from "../storageBudgetService";
import { clearRetentionCheckpoints } from "./cloudRetentionService";

export const REQUIRED_DELETE_CONFIRMATION = "DELETE";

export const USER_CLOUD_SUBCOLLECTIONS = [
  "memory",
  "preferences",
  "instructions",
  "voice_settings",
  "automations",
  "documents",
] as const;

export interface AccountDeletionAdapter {
  deleteThreadMessagesAndThreads: (
    uid: string
  ) => Promise<{ threads: number; messages: number }>;
  deleteSubcollectionDocs: (uid: string, subcollection: string) => Promise<number>;
  deleteUserProfileDoc: (uid: string) => Promise<number>;
  wipeLocalData: (uid: string) => Promise<void>;
  deleteAuthUser: () => Promise<{ ok: boolean; requiresRecentLogin: boolean; error?: string }>;
}

async function deleteSubcollectionBatched(
  uid: string,
  subcollection: string
): Promise<number> {
  let deleted = 0;
  // Loop in bounded batches of 50 (safe under Spark limits & 500-op batch cap)
  for (let pass = 0; pass < 20; pass += 1) {
    const q = query(
      collection(db, "users", uid, subcollection),
      where("ownerId", "==", uid),
      limit(50)
    );
    const snap = await getDocs(q);
    if (snap.empty) break;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    deleted += snap.size;
    if (snap.size < 50) break;
  }
  return deleted;
}

const defaultAccountDeletionAdapter: AccountDeletionAdapter = {
  async deleteThreadMessagesAndThreads(uid) {
    let threads = 0;
    let messages = 0;
    for (let pass = 0; pass < 20; pass += 1) {
      const threadsQ = query(
        collection(db, "users", uid, "threads"),
        where("ownerId", "==", uid),
        limit(25)
      );
      const threadSnap = await getDocs(threadsQ);
      if (threadSnap.empty) break;

      for (const threadDoc of threadSnap.docs) {
        for (let mPass = 0; mPass < 20; mPass += 1) {
          const msgsQ = query(
            collection(db, "users", uid, "threads", threadDoc.id, "messages"),
            where("ownerId", "==", uid),
            limit(50)
          );
          const msgsSnap = await getDocs(msgsQ);
          if (msgsSnap.empty) break;
          const mBatch = writeBatch(db);
          msgsSnap.docs.forEach((d) => mBatch.delete(d.ref));
          await mBatch.commit();
          messages += msgsSnap.size;
          if (msgsSnap.size < 50) break;
        }
        await deleteDoc(threadDoc.ref);
        threads += 1;
      }

      if (threadSnap.size < 25) break;
    }
    return { threads, messages };
  },

  deleteSubcollectionDocs: deleteSubcollectionBatched,

  async deleteUserProfileDoc(uid) {
    await deleteDoc(doc(db, "users", uid));
    return 1;
  },

  async wipeLocalData(uid) {
    wipeUidAccountData(uid);
    await clearAllDurableLocalData(uid);
    await clearTempMediaItems(uid);
    await wipeUidKeystoreSecrets(uid);
    clearRetentionCheckpoints(uid);
    try {
      if (typeof window !== "undefined" && window.localStorage) {
        const prefixes = [
          `jarvis_cloud_sync_enabled_${uid}`,
          `jarvis_cloud_sync_last_${uid}`,
          `jarvis_cloud_sync_restore_${uid}`,
          `jarvis_cloud_sync_error_${uid}`,
          `jarvis_cloud_sync_cp_${uid}_`,
        ];
        const removeKeys: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const key = window.localStorage.key(i);
          if (key && prefixes.some((p) => key.startsWith(p))) {
            removeKeys.push(key);
          }
        }
        removeKeys.forEach((k) => window.localStorage.removeItem(k));
      }
    } catch {
      // ignore storage errors
    }
  },

  async deleteAuthUser() {
    const res = await deleteCurrentAuthAccount();
    return {
      ok: res.deleted,
      requiresRecentLogin: res.requiresRecentLogin,
      error: res.error,
    };
  },
};

/**
 * Permanently deletes a user's cloud data, local device cache, stored API keys,
 * and Firebase Auth user account. Requires explicit confirmation text "DELETE".
 *
 * Sign-out and app uninstall NEVER invoke this function.
 */
export async function deleteUserCloudAndLocalAccount(params: {
  uid: string;
  confirmationText: string;
  adapter?: AccountDeletionAdapter;
}): Promise<AccountDeletionReport> {
  const startedAtMs = Date.now();
  const uid = params.uid.trim();
  const deletedCloudCollections: Record<string, number> = {};
  const failedSteps: Array<{ step: string; reason: string }> = [];

  if (!uid) {
    return {
      uid: "",
      startedAtMs,
      completedAtMs: Date.now(),
      deletedCloudCollections,
      failedSteps: [{ step: "validation", reason: "No authenticated account UID provided." }],
      localWiped: false,
      authDeleted: false,
      requiresRecentLogin: false,
      ok: false,
    };
  }

  if (params.confirmationText.trim() !== REQUIRED_DELETE_CONFIRMATION) {
    return {
      uid,
      startedAtMs,
      completedAtMs: Date.now(),
      deletedCloudCollections,
      failedSteps: [
        {
          step: "confirmation",
          reason: `Type "${REQUIRED_DELETE_CONFIRMATION}" to confirm permanent account deletion.`,
        },
      ],
      localWiped: false,
      authDeleted: false,
      requiresRecentLogin: false,
      ok: false,
    };
  }

  const adapter = params.adapter ?? defaultAccountDeletionAdapter;

  // 1. Delete chat threads and messages
  try {
    const chatRes = await adapter.deleteThreadMessagesAndThreads(uid);
    deletedCloudCollections.messages = chatRes.messages;
    deletedCloudCollections.threads = chatRes.threads;
  } catch (err) {
    failedSteps.push({
      step: "cloud_chats",
      reason: err instanceof Error ? err.message : "Failed to delete cloud chat history.",
    });
  }

  // 2. Delete all other UID-scoped subcollections
  for (const sub of USER_CLOUD_SUBCOLLECTIONS) {
    try {
      const count = await adapter.deleteSubcollectionDocs(uid, sub);
      deletedCloudCollections[sub] = count;
    } catch (err) {
      failedSteps.push({
        step: `cloud_${sub}`,
        reason: err instanceof Error ? err.message : `Failed to delete ${sub} collection.`,
      });
    }
  }

  // 3. Delete profile doc /users/{uid}
  try {
    deletedCloudCollections.profile = await adapter.deleteUserProfileDoc(uid);
  } catch (err) {
    failedSteps.push({
      step: "cloud_profile",
      reason: err instanceof Error ? err.message : "Failed to delete cloud profile document.",
    });
  }

  // 4. Delete Firebase Auth account BEFORE wiping local keys so we report recent-login cleanly
  let authDeleted = false;
  let requiresRecentLogin = false;
  try {
    const authRes = await adapter.deleteAuthUser();
    authDeleted = authRes.ok;
    requiresRecentLogin = authRes.requiresRecentLogin;
    if (!authRes.ok) {
      failedSteps.push({
        step: "firebase_auth",
        reason: authRes.error || "Failed to delete authentication account.",
      });
    }
  } catch (err) {
    failedSteps.push({
      step: "firebase_auth",
      reason: err instanceof Error ? err.message : "Failed to delete authentication account.",
    });
  }

  // 5. Wipe local device data (always run if user confirmed deletion)
  let localWiped = false;
  try {
    await adapter.wipeLocalData(uid);
    localWiped = true;
  } catch (err) {
    failedSteps.push({
      step: "local_wipe",
      reason: err instanceof Error ? err.message : "Failed to wipe local device cache.",
    });
  }

  return {
    uid,
    startedAtMs,
    completedAtMs: Date.now(),
    deletedCloudCollections,
    failedSteps,
    localWiped,
    authDeleted,
    requiresRecentLogin,
    ok: failedSteps.length === 0 && authDeleted && localWiped,
  };
}
