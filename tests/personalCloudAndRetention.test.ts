import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_CLOUD_STORAGE_POLICY,
  DEFAULT_RETENTION_POLICY,
} from "../src/constants/jarvisDefaults";
import { buildAccountStorageKey } from "../src/services/localAccountStore";
import {
  clampRetentionDays,
  clearRetentionCheckpoints,
  computeExpiryMs,
  DAY_MS,
  filterActiveByRetention,
  getActiveRetentionDaysForDocument,
  isExpiredByRetention,
  LIFETIME_COLLECTIONS,
  runIdempotentRetentionCleanup,
  type RetentionCleanupAdapter,
} from "../src/services/sync/cloudRetentionService";
import {
  dedupePendingOperations,
  isCloudSyncEnabled,
  resolveVersionedConflict,
  setCloudSyncEnabled,
} from "../src/services/sync/cloudSyncService";
import {
  deleteUserCloudAndLocalAccount,
  REQUIRED_DELETE_CONFIRMATION,
  type AccountDeletionAdapter,
} from "../src/services/sync/accountDeletionService";
import {
  buildPublicPlatformConfigPayload,
  resolveWorkerPlatformConfig,
} from "../workers/jarvis-managed-ai/src/platformConfig";

test("retention clamping and expiry math enforce 30-90 day document bounds", () => {
  assert.equal(clampRetentionDays(5), 30);
  assert.equal(clampRetentionDays(30), 30);
  assert.equal(clampRetentionDays(60), 60);
  assert.equal(clampRetentionDays(90), 90);
  assert.equal(clampRetentionDays(180), 90);

  const created = 1_700_000_000_000;
  assert.equal(computeExpiryMs(created, 30), created + 30 * DAY_MS);
  assert.equal(isExpiredByRetention({ expiresAtMs: created + 10 }, created + 20), true);
  assert.equal(isExpiredByRetention({ expiresAtMs: created + 100 }, created + 20), false);
  assert.equal(isExpiredByRetention({ expiresAtMs: null }, created + 20), false);

  const active = filterActiveByRetention(
    [
      { id: "expired", expiresAtMs: created - 1 },
      { id: "lifetime", expiresAtMs: null },
      { id: "future", expiresAtMs: created + 5_000 },
    ],
    created
  );
  assert.deepEqual(
    active.map((x) => x.id),
    ["lifetime", "future"]
  );

  assert.equal(getActiveRetentionDaysForDocument("document", DEFAULT_RETENTION_POLICY), 60);
  assert.equal(getActiveRetentionDaysForDocument("attachment", DEFAULT_RETENTION_POLICY), 30);
  assert.equal(getActiveRetentionDaysForDocument("generated_media", DEFAULT_RETENTION_POLICY), 30);
});

test("deterministic conflict resolution uses version, timestamp, delete precedence, and remote tie-break", () => {
  // Higher version wins even if older timestamp
  const vWinner = resolveVersionedConflict(
    { id: "a", version: 2, updatedAtMs: 100 },
    { id: "a", version: 1, updatedAtMs: 999 }
  );
  assert.equal(vWinner.source, "local");

  // Same version -> newer timestamp wins
  const tWinner = resolveVersionedConflict(
    { id: "a", version: 2, updatedAtMs: 100 },
    { id: "a", version: 2, updatedAtMs: 200 }
  );
  assert.equal(tWinner.source, "remote");

  // Same version & timestamp -> delete wins over upsert
  const dWinner = resolveVersionedConflict(
    { id: "a", version: 2, updatedAtMs: 200, deleted: true },
    { id: "a", version: 2, updatedAtMs: 200, deleted: false }
  );
  assert.equal(dWinner.source, "local");

  // Exact tie -> converges deterministically to remote
  const rTie = resolveVersionedConflict(
    { id: "a", version: 2, updatedAtMs: 200 },
    { id: "a", version: 2, updatedAtMs: 200 }
  );
  assert.equal(rTie.source, "remote");
});

test("duplicate pending sync operations collapse per entityType:entityId keeping latest", () => {
  const { kept, droppedIds } = dedupePendingOperations([
    { id: "op1", entityType: "thread", entityId: "t1", createdAtMs: 10 },
    { id: "op2", entityType: "thread", entityId: "t1", createdAtMs: 30 },
    { id: "op3", entityType: "thread", entityId: "t2", createdAtMs: 20 },
    { id: "op4", entityType: "thread", entityId: "t1", createdAtMs: 25 },
  ]);

  assert.deepEqual(
    kept.map((op) => op.id),
    ["op3", "op2"]
  );
  assert.deepEqual(droppedIds.sort(), ["op1", "op4"]);
});

test("cloud sync defaults enabled for verified non-anonymous accounts and respects explicit opt-out", () => {
  const uid = "uid_sync_default_test";
  assert.equal(isCloudSyncEnabled(uid, { isAuthenticatedNonAnonymous: true }), true);
  assert.equal(isCloudSyncEnabled(uid, { isAuthenticatedNonAnonymous: false }), false);

  setCloudSyncEnabled(uid, false);
  assert.equal(isCloudSyncEnabled(uid, { isAuthenticatedNonAnonymous: true }), false);

  setCloudSyncEnabled(uid, true);
  assert.equal(isCloudSyncEnabled(uid, { isAuthenticatedNonAnonymous: false }), true);
});

test("UID isolation keeps storage namespaces strictly separate and never uses email as key", () => {
  const keyA = buildAccountStorageKey("firebase_uid_alpha", "memories");
  const keyB = buildAccountStorageKey("firebase_uid_beta", "memories");
  assert.notEqual(keyA, keyB);
  assert.ok(keyA.includes("firebase_uid_alpha"));
  assert.ok(keyB.includes("firebase_uid_beta"));
  assert.throws(() => buildAccountStorageKey("   ", "memories"));
});

test("idempotent retention cleanup expires 30-day chats and temp docs while preserving lifetime collections", async () => {
  const uid = "uid_retention_test";
  clearRetentionCheckpoints(uid);

  const now = 1_750_000_000_000;
  let chatCutoffSeen = 0;
  let docCalls = 0;
  const mockAdapter: RetentionCleanupAdapter = {
    async deleteExpiredCloudChatHistory(_u, cutoffMs) {
      chatCutoffSeen = cutoffMs;
      return { removedThreads: 2, removedMessages: 14 };
    },
    async deleteExpiredCloudDocuments() {
      docCalls += 1;
      return { removedDocuments: 3 };
    },
    async deleteExpiredLocalChatHistory() {
      return { removedLocalThreads: 1 };
    },
  };

  const first = await runIdempotentRetentionCleanup({
    uid,
    nowMs: now,
    force: true,
    adapter: mockAdapter,
  });

  assert.equal(first.skipped, false);
  assert.equal(chatCutoffSeen, now - 30 * DAY_MS);
  assert.equal(first.removedThreads, 2);
  assert.equal(first.removedMessages, 14);
  assert.equal(first.removedDocuments, 3);
  assert.equal(first.removedLocalThreads, 1);
  assert.equal(first.totalRemoved, 20);
  assert.deepEqual(first.preservedLifetimeCollections, LIFETIME_COLLECTIONS);
  for (const lifetime of [
    "profile",
    "memory",
    "preferences",
    "instructions",
    "voice_settings",
    "automations",
  ]) {
    assert.ok(first.preservedLifetimeCollections.includes(lifetime as never));
  }

  // Second call within 12 hours must skip (idempotent & Spark-quota friendly)
  const second = await runIdempotentRetentionCleanup({
    uid,
    nowMs: now + 60_000,
    adapter: mockAdapter,
  });
  assert.equal(second.skipped, true);
  assert.equal(docCalls, 1);

  clearRetentionCheckpoints(uid);
});

test("retention cleanup handles partial adapter failures gracefully without throwing", async () => {
  const uid = "uid_retention_fail_test";
  clearRetentionCheckpoints(uid);

  const failingAdapter: RetentionCleanupAdapter = {
    async deleteExpiredCloudChatHistory() {
      throw new Error("Network offline");
    },
    async deleteExpiredCloudDocuments() {
      return { removedDocuments: 2 };
    },
    async deleteExpiredLocalChatHistory() {
      return { removedLocalThreads: 1 };
    },
  };

  const res = await runIdempotentRetentionCleanup({
    uid,
    force: true,
    adapter: failingAdapter,
  });
  assert.equal(res.skipped, false);
  assert.equal(res.removedDocuments, 2);
  assert.equal(res.removedLocalThreads, 1);
  assert.equal(res.failedSteps.length, 1);
  assert.equal(res.failedSteps[0]?.step, "cloud_chat_history");

  clearRetentionCheckpoints(uid);
});

test("account deletion requires exact DELETE confirmation and reports partial failures honestly", async () => {
  let wiped = false;
  let authDeleted = false;
  const subcollectionsDeleted: string[] = [];

  const mockAdapter: AccountDeletionAdapter = {
    async deleteThreadMessagesAndThreads() {
      return { threads: 3, messages: 20 };
    },
    async deleteSubcollectionDocs(_uid, sub) {
      subcollectionsDeleted.push(sub);
      if (sub === "documents") {
        throw new Error("Temporary Firestore timeout");
      }
      return 2;
    },
    async deleteUserProfileDoc() {
      return 1;
    },
    async wipeLocalData() {
      wiped = true;
    },
    async deleteAuthUser() {
      authDeleted = false;
      return {
        ok: false,
        requiresRecentLogin: true,
        error: "Please sign in again before deleting your account.",
      };
    },
  };

  // Wrong confirmation text MUST abort without touching data
  const rejected = await deleteUserCloudAndLocalAccount({
    uid: "uid_del_1",
    confirmationText: "delete",
    adapter: mockAdapter,
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.localWiped, false);
  assert.equal(subcollectionsDeleted.length, 0);

  // Exact DELETE confirmation executes all steps and reports partial failures
  const partial = await deleteUserCloudAndLocalAccount({
    uid: "uid_del_1",
    confirmationText: REQUIRED_DELETE_CONFIRMATION,
    adapter: mockAdapter,
  });
  assert.equal(partial.ok, false);
  assert.equal(partial.localWiped, true);
  assert.equal(partial.authDeleted, false);
  assert.equal(partial.requiresRecentLogin, true);
  assert.equal(wiped, true);
  assert.equal(authDeleted, false);
  assert.equal(partial.deletedCloudCollections.threads, 3);
  assert.equal(partial.deletedCloudCollections.messages, 20);
  assert.equal(partial.deletedCloudCollections.memory, 2);
  assert.equal(partial.deletedCloudCollections.profile, 1);
  assert.equal(partial.failedSteps.length, 2);
  assert.ok(partial.failedSteps.some((s) => s.step === "cloud_documents"));
  assert.ok(partial.failedSteps.some((s) => s.step === "firebase_auth"));
});

test("Worker /config payload includes retention and local_only storage policies with safe env overrides", () => {
  const resolved = resolveWorkerPlatformConfig({
    RETENTION_POLICY_JSON: JSON.stringify({
      chatHistoryDays: 30,
      documentsDays: 75,
      attachmentsDays: 45,
      generatedMediaDays: 10, // should clamp up to 30
    }),
    STORAGE_POLICY_JSON: JSON.stringify({
      binaryStorageMode: "paid_cloud_bucket", // must stay local_only
      syncBatchSize: 20,
    }),
  });
  const payload = buildPublicPlatformConfigPayload(resolved);
  const retention = payload.retention as {
    chatHistoryDays: number;
    documentsDays: number;
    attachmentsDays: number;
    generatedMediaDays: number;
  };
  const storage = payload.storage as {
    binaryStorageMode: string;
    syncBatchSize: number;
  };

  assert.equal(retention.chatHistoryDays, 30);
  assert.equal(retention.documentsDays, 75);
  assert.equal(retention.attachmentsDays, 45);
  assert.equal(retention.generatedMediaDays, 30);
  assert.equal(storage.binaryStorageMode, "local_only");
  assert.equal(storage.syncBatchSize, 20);
  assert.equal(DEFAULT_CLOUD_STORAGE_POLICY.binaryStorageMode, "local_only");
});

test("firestore.rules enforces strict UID isolation and local_only document retention invariants", () => {
  const rulesPath = path.resolve(process.cwd(), "firestore.rules");
  const rules = fs.readFileSync(rulesPath, "utf8");

  for (const sub of [
    "match /memory/{memoryId}",
    "match /preferences/{preferenceId}",
    "match /instructions/{instructionId}",
    "match /voice_settings/{settingId}",
    "match /automations/{automationId}",
    "match /documents/{documentId}",
  ]) {
    assert.ok(rules.includes(sub), `Missing rules block: ${sub}`);
  }

  assert.ok(rules.includes("data.storageBackend == 'local_only'"));
  assert.ok(rules.includes("isBoundedInt(data.retentionDays, 30, 90)"));
  assert.ok(rules.includes("isValidRetentionMap(data.retention)"));
  assert.ok(rules.includes("isValidStoragePolicyMap(data.storage)"));
  assert.ok(rules.includes("resource.data.ownerId == request.auth.uid"));
  assert.ok(rules.includes("isAuthorizedOwner(userId)"));
});
