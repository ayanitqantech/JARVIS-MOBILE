import { DEFAULT_RETENTION_POLICY } from "../../constants/jarvisDefaults";
import type {
  CloudDocumentMetadataRecord,
  RetentionPolicyConfig,
} from "../../types/jarvis";
import { getActiveRetentionPolicy } from "../platform/platformConfigService";
import {
  deleteLocalConversation,
  listLocalConversations,
} from "../storage/sqliteStore";
import {
  collection,
  getDocs,
  limit,
  query,
  where,
  writeBatch,
  type Timestamp,
} from "firebase/firestore";
import { db } from "../firebaseClient";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const RETENTION_CLEANUP_INTERVAL_MS = 12 * 60 * 60 * 1000;

/**
 * Collections that are strictly preserved for the lifetime of the account.
 * Routine retention cleanup MUST NEVER delete from these collections.
 */
export const LIFETIME_COLLECTIONS = [
  "profile",
  "memory",
  "preferences",
  "instructions",
  "voice_settings",
  "automations",
] as const;

export type LifetimeCollectionName = (typeof LIFETIME_COLLECTIONS)[number];

const LAST_CLEANUP_KEY_PREFIX = "jarvis_retention_last_cleanup_";
const LAST_CLEANUP_COUNT_KEY_PREFIX = "jarvis_retention_last_count_";
const memLastCleanup = new Map<string, number>();
const memLastRemovedCount = new Map<string, number>();

export function clampRetentionDays(
  days: number,
  minDays: number = DEFAULT_RETENTION_POLICY.minRetentionDays,
  maxDays: number = DEFAULT_RETENTION_POLICY.maxRetentionDays
): number {
  const safeMin = Math.max(1, Math.floor(Number.isFinite(minDays) ? minDays : 30));
  const safeMax = Math.max(safeMin, Math.floor(Number.isFinite(maxDays) ? maxDays : 90));
  const raw = Math.floor(Number.isFinite(days) ? days : safeMin);
  return Math.min(Math.max(raw, safeMin), safeMax);
}

export function computeExpiryMs(createdAtMs: number, retentionDays: number): number {
  const base = Number.isFinite(createdAtMs) && createdAtMs > 0 ? createdAtMs : Date.now();
  const safeDays = Math.max(1, Math.floor(Number.isFinite(retentionDays) ? retentionDays : 30));
  return base + safeDays * DAY_MS;
}

export function getActiveRetentionDaysForDocument(
  kind: CloudDocumentMetadataRecord["kind"],
  policy: RetentionPolicyConfig = getActiveRetentionPolicy()
): number {
  const min = policy.minRetentionDays ?? 30;
  const max = policy.maxRetentionDays ?? 90;
  if (kind === "attachment" || kind === "temp_upload") {
    return clampRetentionDays(policy.attachmentsDays, min, max);
  }
  if (kind === "generated_media") {
    return clampRetentionDays(policy.generatedMediaDays, min, max);
  }
  return clampRetentionDays(policy.documentsDays, min, max);
}

export function isExpiredByRetention(
  item: { expiresAtMs?: number | null },
  nowMs = Date.now()
): boolean {
  if (typeof item.expiresAtMs !== "number" || !Number.isFinite(item.expiresAtMs)) {
    return false;
  }
  return item.expiresAtMs <= nowMs;
}

export function filterActiveByRetention<T extends { expiresAtMs?: number | null }>(
  items: T[],
  nowMs = Date.now()
): T[] {
  return items.filter((item) => !isExpiredByRetention(item, nowMs));
}

export function getLastRetentionCleanupMs(uid: string): number | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(`${LAST_CLEANUP_KEY_PREFIX}${uid}`);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  } catch {
    // ignore
  }
  const mem = memLastCleanup.get(uid);
  return mem && mem > 0 ? mem : null;
}

export function setLastRetentionCleanupMs(uid: string, ts: number): void {
  memLastCleanup.set(uid, ts);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(`${LAST_CLEANUP_KEY_PREFIX}${uid}`, String(ts));
    }
  } catch {
    // ignore
  }
}

export function getLastRetentionRemovedCount(uid: string): number {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      const raw = window.localStorage.getItem(`${LAST_CLEANUP_COUNT_KEY_PREFIX}${uid}`);
      const parsed = raw ? Number(raw) : NaN;
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  } catch {
    // ignore
  }
  return memLastRemovedCount.get(uid) ?? 0;
}

function setLastRetentionRemovedCount(uid: string, count: number): void {
  memLastRemovedCount.set(uid, count);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(`${LAST_CLEANUP_COUNT_KEY_PREFIX}${uid}`, String(count));
    }
  } catch {
    // ignore
  }
}

export function clearRetentionCheckpoints(uid: string): void {
  memLastCleanup.delete(uid);
  memLastRemovedCount.delete(uid);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.removeItem(`${LAST_CLEANUP_KEY_PREFIX}${uid}`);
      window.localStorage.removeItem(`${LAST_CLEANUP_COUNT_KEY_PREFIX}${uid}`);
    }
  } catch {
    // ignore
  }
}

export interface RetentionCleanupAdapter {
  deleteExpiredCloudChatHistory: (
    uid: string,
    chatCutoffMs: number
  ) => Promise<{ removedThreads: number; removedMessages: number }>;
  deleteExpiredCloudDocuments: (
    uid: string,
    nowMs: number
  ) => Promise<{ removedDocuments: number }>;
  deleteExpiredLocalChatHistory: (
    uid: string,
    chatCutoffMs: number
  ) => Promise<{ removedLocalThreads: number }>;
}

export interface RetentionCleanupResult {
  skipped: boolean;
  ranAtMs: number;
  chatCutoffMs: number;
  removedThreads: number;
  removedMessages: number;
  removedDocuments: number;
  removedLocalThreads: number;
  totalRemoved: number;
  preservedLifetimeCollections: readonly LifetimeCollectionName[];
  failedSteps: Array<{ step: string; reason: string }>;
}

function toTimestampMs(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (val && typeof val === "object" && "toMillis" in val) {
    const fn = (val as Timestamp).toMillis;
    if (typeof fn === "function") return fn.call(val);
  }
  return null;
}

const defaultFirestoreRetentionAdapter: RetentionCleanupAdapter = {
  async deleteExpiredCloudChatHistory(uid, chatCutoffMs) {
    let removedThreads = 0;
    let removedMessages = 0;

    // Bounded read (Spark-friendly: max 50 threads per cycle)
    const threadsQ = query(
      collection(db, "users", uid, "threads"),
      where("ownerId", "==", uid),
      limit(50)
    );
    const threadSnap = await getDocs(threadsQ);

    for (const threadDoc of threadSnap.docs) {
      const data = threadDoc.data();
      const updatedMs = toTimestampMs(data.updatedAt);
      const explicitExpiresMs = toTimestampMs(data.expiresAtMs);
      const threadExpired =
        (explicitExpiresMs !== null && explicitExpiresMs <= Date.now()) ||
        (updatedMs !== null && updatedMs <= chatCutoffMs);

      // Clean expired messages inside thread (bounded to 100 per thread per cycle)
      const msgsQ = query(
        collection(db, "users", uid, "threads", threadDoc.id, "messages"),
        where("ownerId", "==", uid),
        limit(100)
      );
      const msgsSnap = await getDocs(msgsQ);
      const expiredMsgs = msgsSnap.docs.filter((msgDoc) => {
        const msgData = msgDoc.data();
        const msgExpires = toTimestampMs(msgData.expiresAtMs);
        if (msgExpires !== null) return msgExpires <= Date.now();
        const msgCreated = toTimestampMs(msgData.createdAt);
        return msgCreated !== null && msgCreated <= chatCutoffMs;
      });

      if (expiredMsgs.length > 0 || threadExpired) {
        const batch = writeBatch(db);
        const docsToDelete = threadExpired ? msgsSnap.docs : expiredMsgs;
        for (const msgDoc of docsToDelete) {
          batch.delete(msgDoc.ref);
          removedMessages += 1;
        }
        // Only delete the thread shell if all fetched messages are deleted or thread itself is expired
        if (threadExpired && msgsSnap.size < 100) {
          batch.delete(threadDoc.ref);
          removedThreads += 1;
        }
        await batch.commit();
      }
    }

    return { removedThreads, removedMessages };
  },

  async deleteExpiredCloudDocuments(uid, nowMs) {
    let removedDocuments = 0;
    const docsQ = query(
      collection(db, "users", uid, "documents"),
      where("ownerId", "==", uid),
      limit(100)
    );
    const snap = await getDocs(docsQ);
    const expiredDocs = snap.docs.filter((d) => {
      const data = d.data();
      const exp = toTimestampMs(data.expiresAtMs);
      return exp !== null && exp <= nowMs;
    });

    if (expiredDocs.length > 0) {
      const batch = writeBatch(db);
      for (const d of expiredDocs) {
        batch.delete(d.ref);
        removedDocuments += 1;
      }
      await batch.commit();
    }

    return { removedDocuments };
  },

  async deleteExpiredLocalChatHistory(uid, chatCutoffMs) {
    let removedLocalThreads = 0;
    const convs = await listLocalConversations(uid);
    for (const conv of convs) {
      if (conv.updatedAtMs > 0 && conv.updatedAtMs <= chatCutoffMs) {
        await deleteLocalConversation(uid, conv.id);
        removedLocalThreads += 1;
      }
    }
    return { removedLocalThreads };
  },
};

/**
 * Runs an idempotent, quota-bounded retention cleanup pass for a single UID.
 *
 * NOTE: Cloud Firestore automatic TTL is NOT guaranteed free on the Spark plan.
 * Instead, this engine performs bounded client-triggered cleanup throttled to
 * once every 12 hours using explicit `expiresAtMs` / `chatHistoryDays` rules.
 *
 * Lifetime collections (profile, memory, preferences, instructions,
 * voice_settings, automations) are NEVER touched.
 */
export async function runIdempotentRetentionCleanup(params: {
  uid: string;
  nowMs?: number;
  force?: boolean;
  policy?: RetentionPolicyConfig;
  adapter?: RetentionCleanupAdapter;
  skipCloud?: boolean;
}): Promise<RetentionCleanupResult> {
  const nowMs = params.nowMs ?? Date.now();
  const policy = params.policy ?? getActiveRetentionPolicy();
  const chatHistoryDays = Math.max(1, Math.floor(policy.chatHistoryDays || 30));
  const chatCutoffMs = nowMs - chatHistoryDays * DAY_MS;

  const lastCleanupMs = getLastRetentionCleanupMs(params.uid);
  if (
    !params.force &&
    lastCleanupMs !== null &&
    nowMs - lastCleanupMs < RETENTION_CLEANUP_INTERVAL_MS
  ) {
    return {
      skipped: true,
      ranAtMs: nowMs,
      chatCutoffMs,
      removedThreads: 0,
      removedMessages: 0,
      removedDocuments: 0,
      removedLocalThreads: 0,
      totalRemoved: 0,
      preservedLifetimeCollections: LIFETIME_COLLECTIONS,
      failedSteps: [],
    };
  }

  const adapter = params.adapter ?? defaultFirestoreRetentionAdapter;
  const failedSteps: Array<{ step: string; reason: string }> = [];
  let removedThreads = 0;
  let removedMessages = 0;
  let removedDocuments = 0;
  let removedLocalThreads = 0;

  if (!params.skipCloud) {
    try {
      const chatRes = await adapter.deleteExpiredCloudChatHistory(
        params.uid,
        chatCutoffMs
      );
      removedThreads = chatRes.removedThreads;
      removedMessages = chatRes.removedMessages;
    } catch (err) {
      failedSteps.push({
        step: "cloud_chat_history",
        reason: err instanceof Error ? err.message : "Failed to clean expired chat history.",
      });
    }

    try {
      const docRes = await adapter.deleteExpiredCloudDocuments(params.uid, nowMs);
      removedDocuments = docRes.removedDocuments;
    } catch (err) {
      failedSteps.push({
        step: "cloud_documents",
        reason: err instanceof Error ? err.message : "Failed to clean expired file metadata.",
      });
    }
  }

  try {
    const localRes = await adapter.deleteExpiredLocalChatHistory(
      params.uid,
      chatCutoffMs
    );
    removedLocalThreads = localRes.removedLocalThreads;
  } catch (err) {
    failedSteps.push({
      step: "local_chat_history",
      reason: err instanceof Error ? err.message : "Failed to clean expired local chats.",
    });
  }

  const totalRemoved =
    removedThreads + removedMessages + removedDocuments + removedLocalThreads;

  // Record checkpoint even if one optional step failed so we don't spam Spark quota on retries
  setLastRetentionCleanupMs(params.uid, nowMs);
  setLastRetentionRemovedCount(params.uid, totalRemoved);

  return {
    skipped: false,
    ranAtMs: nowMs,
    chatCutoffMs,
    removedThreads,
    removedMessages,
    removedDocuments,
    removedLocalThreads,
    totalRemoved,
    preservedLifetimeCollections: LIFETIME_COLLECTIONS,
    failedSteps,
  };
}
