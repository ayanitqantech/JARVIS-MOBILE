import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { CentralConfigStore } from "../server/config/configStore";
import { ServerQuotaService } from "../server/quota/quotaService";
import { RewardedAdService } from "../server/ads/rewardService";
import { SecureUploadService } from "../server/uploads/uploadService";
import { NotificationInfrastructureService } from "../server/notifications/notificationService";
import { FakeFirestoreClient } from "../server/storage/fakeFirestoreClient";
import {
  FirebaseStorageBinaryStore,
  InMemoryBinaryStore,
  type FirebaseStorageBucketLike,
} from "../server/storage/binaryStores";
import { createFirestorePlatformRepositories } from "../server/storage/repositoryFactory";
import {
  QuotaLedgerDurableObject,
  type SqlStorageLike,
} from "../workers/jarvis-managed-ai/src/quotaLedgerDo";
import { reserveWorkerQuotaDistributed } from "../workers/jarvis-managed-ai/src/quotaTracker";

/** Valid minimal 1x1 PNG buffer passing magic-byte validation. */
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** Minimal in-memory SQLite-like adapter for testing QuotaLedgerDurableObject. */
function createInMemorySqlStorage(): SqlStorageLike {
  const buckets = new Map<string, number>();
  const inflight = new Map<
    string,
    { reservation_id: string; date_key: string; month_key: string; created_at_ms: number }
  >();
  let nextHitId = 1;
  const rateHits: Array<{ id: number; route_key: string; ts_ms: number }> = [];

  return {
    exec(query: string, ...bindings: unknown[]) {
      const q = query.replace(/\s+/g, " ").trim();
      if (q.startsWith("CREATE TABLE")) {
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT used_count FROM quota_buckets")) {
        const key = `${bindings[0]}::${bindings[1]}`;
        return {
          toArray: () =>
            buckets.has(key) ? [{ used_count: buckets.get(key)! }] : [],
        };
      }
      if (q.startsWith("INSERT INTO quota_buckets")) {
        const key = `${bindings[0]}::${bindings[1]}`;
        const delta = Number(bindings[2]);
        buckets.set(key, (buckets.get(key) || 0) + delta);
        return { toArray: () => [] };
      }
      if (q.startsWith("DELETE FROM quota_inflight WHERE created_at_ms < ?")) {
        const cutoff = Number(bindings[0]);
        for (const [id, row] of inflight.entries()) {
          if (row.created_at_ms < cutoff) inflight.delete(id);
        }
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT COUNT(*) AS cnt FROM quota_inflight WHERE date_key = ?")) {
        const dateKey = String(bindings[0]);
        let cnt = 0;
        for (const row of inflight.values()) {
          if (row.date_key === dateKey) cnt += 1;
        }
        return { toArray: () => [{ cnt }] };
      }
      if (q.startsWith("SELECT COUNT(*) AS cnt FROM quota_inflight WHERE month_key = ?")) {
        const monthKey = String(bindings[0]);
        let cnt = 0;
        for (const row of inflight.values()) {
          if (row.month_key === monthKey) cnt += 1;
        }
        return { toArray: () => [{ cnt }] };
      }
      if (q.startsWith("INSERT OR REPLACE INTO quota_inflight")) {
        const reservation_id = String(bindings[0]);
        inflight.set(reservation_id, {
          reservation_id,
          date_key: String(bindings[1]),
          month_key: String(bindings[2]),
          created_at_ms: Number(bindings[3]),
        });
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT date_key, month_key FROM quota_inflight WHERE reservation_id = ?")) {
        const row = inflight.get(String(bindings[0]));
        return {
          toArray: () => (row ? [{ date_key: row.date_key, month_key: row.month_key }] : []),
        };
      }
      if (q.startsWith("SELECT reservation_id FROM quota_inflight WHERE reservation_id = ?")) {
        const row = inflight.get(String(bindings[0]));
        return {
          toArray: () => (row ? [{ reservation_id: row.reservation_id }] : []),
        };
      }
      if (q.startsWith("DELETE FROM quota_inflight WHERE reservation_id = ?")) {
        inflight.delete(String(bindings[0]));
        return { toArray: () => [] };
      }
      if (q.startsWith("DELETE FROM rate_hits WHERE ts_ms <= ?")) {
        const cutoff = Number(bindings[0]);
        for (let i = rateHits.length - 1; i >= 0; i--) {
          if (rateHits[i].ts_ms <= cutoff) rateHits.splice(i, 1);
        }
        return { toArray: () => [] };
      }
      if (q.startsWith("SELECT COUNT(*) AS cnt, MIN(ts_ms) AS oldest_ts FROM rate_hits")) {
        const routeKey = String(bindings[0]);
        const cutoff = Number(bindings[1]);
        const matching = rateHits.filter((h) => h.route_key === routeKey && h.ts_ms > cutoff);
        const oldest =
          matching.length > 0 ? Math.min(...matching.map((m) => m.ts_ms)) : null;
        return { toArray: () => [{ cnt: matching.length, oldest_ts: oldest }] };
      }
      if (q.startsWith("INSERT INTO rate_hits")) {
        rateHits.push({
          id: nextHitId++,
          route_key: String(bindings[0]),
          ts_ms: Number(bindings[1]),
        });
        return { toArray: () => [] };
      }
      throw new Error(`Unexpected SQL in test fake: ${q}`);
    },
  };
}

describe("Phase 2 — Durable Firestore Repository Persistence & Restart Survival", () => {
  it("persists CentralConfigStore updates across simulated restarts", async () => {
    const db = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(db);

    const store1 = new CentralConfigStore(undefined, { configRepo: repos.config });
    const patchRes = await store1.applyAdminPatchAsync(
      {
        maintenance: { enabled: true, message: "Upgrading storage backend" },
        quotas: { user: { dailyRequests: 120 } },
      },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );
    assert.equal(patchRes.ok, true);

    // Simulate process restart with a brand new CentralConfigStore instance.
    const store2 = new CentralConfigStore(undefined, { configRepo: repos.config });
    const hydrated = await store2.hydrateFromRepository();
    assert.equal(hydrated, true);
    assert.equal(store2.getConfig().maintenance.enabled, true);
    assert.equal(store2.getConfig().maintenance.message, "Upgrading storage backend");
    assert.equal(store2.getConfig().quotas.user.dailyRequests, 120);
  });

  it("enforces atomic quota concurrency, release, overnight UTC rollover safety, and restart survival", async () => {
    const db = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(db);
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    await configStore.applyAdminPatchAsync(
      { quotas: { user: { dailyRequests: 2, monthlyRequests: 10, requestsPerMinute: 10 } } },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );

    const quota1 = new ServerQuotaService(configStore, repos.quota);
    const day1Ms = Date.UTC(2026, 5, 10, 23, 59, 50);
    const day2Ms = Date.UTC(2026, 5, 11, 0, 0, 10);

    // 4 concurrent reservations when daily limit is 2 -> exactly 2 must succeed!
    const results = await Promise.all([
      quota1.reserveQuota({ uid: "user_a", tier: "user", providerId: "groq", modelId: "llama-3.3-70b-versatile", requestId: "r1", nowMs: day1Ms }),
      quota1.reserveQuota({ uid: "user_a", tier: "user", providerId: "groq", modelId: "llama-3.3-70b-versatile", requestId: "r2", nowMs: day1Ms }),
      quota1.reserveQuota({ uid: "user_a", tier: "user", providerId: "groq", modelId: "llama-3.3-70b-versatile", requestId: "r3", nowMs: day1Ms }),
      quota1.reserveQuota({ uid: "user_a", tier: "user", providerId: "groq", modelId: "llama-3.3-70b-versatile", requestId: "r4", nowMs: day1Ms }),
    ]);
    const okOnes = results.filter((r) => r.ok);
    const rejectedOnes = results.filter((r) => !r.ok);
    assert.equal(okOnes.length, 2);
    assert.equal(rejectedOnes.length, 2);

    // Commit one AFTER midnight UTC rollover -> must charge day1 bucket, NOT day2!
    const [first, second] = okOnes;
    assert.ok(first.ok && second.ok);
    assert.equal(
      await quota1.commitQuota({
        uid: "user_a",
        reservationId: first.reservation.reservationId,
        promptTokens: 12,
        completionTokens: 20,
        inputChars: 40,
        outputChars: 80,
        nowMs: day2Ms,
      }),
      true
    );
    assert.equal(
      await quota1.releaseQuota({
        uid: "user_a",
        reservationId: second.reservation.reservationId,
        errorCode: "upstream_502",
        nowMs: day2Ms,
      }),
      true
    );

    // Simulated restart: counters and history survive in Firestore repository.
    const quota2 = new ServerQuotaService(configStore, repos.quota);
    const statusDay1 = await quota2.getStatus("user_a", "user", day1Ms);
    const statusDay2 = await quota2.getStatus("user_a", "user", day2Ms);
    assert.equal(statusDay1.dailyUsed, 1);
    assert.equal(statusDay2.dailyUsed, 0);
    assert.equal(statusDay2.monthlyUsed, 1);

    // Cross-user isolation check.
    const statusUserB = await quota2.getStatus("user_b", "user", day1Ms);
    assert.equal(statusUserB.dailyUsed, 0);
    const history = await quota2.getHistory("user_a", 10);
    assert.equal(history.length, 2);
  });

  it("enforces global transactionId idempotency, restart survival, and atomic reward grants", async () => {
    const secret = "test_phase2_reward_hmac_secret_32bytes!";
    const db = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(db);
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    await configStore.applyAdminPatchAsync(
      {
        featureFlags: { rewardedAdsEnabled: true },
        ads: { enabled: true, providerMode: "ssv_hmac", rewardRequestsPerCompletion: 5, maxRewardsPerDay: 2, cooldownSeconds: 60 },
      },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );

    const quota = new ServerQuotaService(configStore, repos.quota);
    const rewards1 = new RewardedAdService({
      configStore,
      quotaService: quota,
      rewardRepo: repos.rewards,
      signingSecretProvider: () => secret,
    });
    const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);

    const sA = await rewards1.issueSessionAsync("uid_alice", nowMs);
    const sB = await rewards1.issueSessionAsync("uid_bob", nowMs);
    assert.equal(sA.ok, true);
    assert.equal(sB.ok, true);
    if (!sA.ok || !sB.ok) return;

    const txId = "tx_global_unique_001";
    const badSig = "0".repeat(64);
    const invalidAttempt = await rewards1.verifyAndGrantReward({
      uid: "uid_alice",
      sessionId: sA.session.sessionId,
      transactionId: txId,
      signature: badSig,
      nowMs,
    });
    assert.equal(invalidAttempt.ok, false);
    assert.equal(invalidAttempt.statusCode, 403);

    // Invalid signature must NOT burn the session — valid retry succeeds!
    const validSigA = crypto
      .createHmac("sha256", secret)
      .update(`${sA.session.sessionId}:uid_alice:${sA.session.nonce}:${txId}`)
      .digest("hex");
    const validSigB = crypto
      .createHmac("sha256", secret)
      .update(`${sB.session.sessionId}:uid_bob:${sB.session.nonce}:${txId}`)
      .digest("hex");

    const granted = await rewards1.verifyAndGrantReward({
      uid: "uid_alice",
      sessionId: sA.session.sessionId,
      transactionId: txId,
      signature: validSigA,
      nowMs,
    });
    assert.equal(granted.ok, true);
    assert.equal(granted.bonusBalanceToday, 5);

    // Restart survival + global cross-user replay prevention.
    const rewards2 = new RewardedAdService({
      configStore,
      quotaService: new ServerQuotaService(configStore, repos.quota),
      rewardRepo: repos.rewards,
      signingSecretProvider: () => secret,
    });
    const replayBob = await rewards2.verifyAndGrantReward({
      uid: "uid_bob",
      sessionId: sB.session.sessionId,
      transactionId: txId,
      signature: validSigB,
      nowMs: nowMs + 120_000,
    });
    assert.equal(replayBob.ok, false);
    assert.equal(replayBob.statusCode, 409);

    const historyAlice = await rewards2.getHistoryAsync("uid_alice", 10);
    assert.equal(historyAlice.length, 2);
    assert.equal(historyAlice.filter((h) => h.status === "granted").length, 1);
    assert.equal(historyAlice.filter((h) => h.status === "rejected_invalid").length, 1);
    assert.equal(
      historyAlice.find((h) => h.status === "granted")?.transactionId,
      txId
    );
  });

  it("persists uploads across restarts, enforces 410 expiry, cross-user isolation, and handles Blaze 402 clearly", async () => {
    const db = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(db);
    const binaryStore = new InMemoryBinaryStore();
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    const signingSecret = "upload_signing_secret_phase2";

    const uploads1 = new SecureUploadService({
      configStore,
      uploadRepo: repos.uploads,
      binaryStore,
      signingSecretProvider: () => signingSecret,
    });
    const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
    const stored = await uploads1.storeUploadAsync({
      ownerUid: "uid_alice",
      fileName: "diagram.png",
      claimedMimeType: "image/png",
      content: VALID_PNG,
      kind: "temp_upload",
      nowMs,
    });
    assert.equal(stored.ok, true);
    if (!stored.ok) return;

    const url = new URL(stored.downloadUrl, "http://localhost:3000");
    const exp = Number(url.searchParams.get("exp"));
    const sig = String(url.searchParams.get("sig"));

    // Simulated restart: fresh SecureUploadService reads from same Firestore + binary store.
    const uploads2 = new SecureUploadService({
      configStore,
      uploadRepo: repos.uploads,
      binaryStore,
      signingSecretProvider: () => signingSecret,
    });
    const dlOk = await uploads2.verifySignedDownloadAsync({
      fileId: stored.metadata.fileId,
      uid: "uid_alice",
      exp,
      sig,
      nowMs: nowMs + 1000,
    });
    assert.equal(dlOk.ok, true);
    if (dlOk.ok) {
      assert.deepEqual(dlOk.buffer, VALID_PNG);
    }

    // Cross-user delete must fail.
    assert.equal(await uploads2.deleteUploadAsync(stored.metadata.fileId, "uid_bob"), false);

    // Expired file with a freshly signed future URL returns 410 (not 404).
    const pastStore = await uploads2.storeUploadAsync({
      ownerUid: "uid_alice",
      fileName: "old.png",
      claimedMimeType: "image/png",
      content: VALID_PNG,
      kind: "temp_upload",
      nowMs: nowMs - 48 * 3600_000,
    });
    assert.equal(pastStore.ok, true);
    if (!pastStore.ok) return;
    const futureLink = new URL(
      uploads2.createSignedDownloadUrl(pastStore.metadata.fileId, "uid_alice", nowMs),
      "http://localhost:3000"
    );
    const expiredDl = await uploads2.verifySignedDownloadAsync({
      fileId: pastStore.metadata.fileId,
      uid: "uid_alice",
      exp: Number(futureLink.searchParams.get("exp")),
      sig: String(futureLink.searchParams.get("sig")),
      nowMs,
    });
    assert.equal(expiredDl.ok, false);
    if (!expiredDl.ok) assert.equal(expiredDl.statusCode, 410);

    // Blaze-required 402 error surfaced cleanly as 503.
    const sparkBlockedBucket: FirebaseStorageBucketLike = {
      file() {
        return {
          async save() {
            throw new Error("HTTP 402: billing account is not enabled for this bucket");
          },
          async download() {
            throw new Error("not found");
          },
          async delete() {},
        };
      },
    };
    const blazeStore = new FirebaseStorageBinaryStore(() => sparkBlockedBucket);
    const blazeUploads = new SecureUploadService({
      configStore,
      uploadRepo: repos.uploads,
      binaryStore: blazeStore,
      signingSecretProvider: () => signingSecret,
    });
    const blockedRes = await blazeUploads.storeUploadAsync({
      ownerUid: "uid_alice",
      fileName: "blocked.png",
      claimedMimeType: "image/png",
      content: VALID_PNG,
      nowMs,
    });
    assert.equal(blockedRes.ok, false);
    if (!blockedRes.ok) {
      assert.equal(blockedRes.statusCode, 503);
      assert.match(blockedRes.error, /Blaze/i);
    }
  });

  it("persists notification devices, broadcast index cleanup, preferences, and read state across restarts", async () => {
    const db = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(db);
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    await configStore.applyAdminPatchAsync(
      { notifications: { maxDevicesPerUser: 2, historyRetentionCount: 10 } },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );

    const notif1 = new NotificationInfrastructureService({
      configStore,
      notificationRepo: repos.notifications,
    });

    assert.equal(
      (
        await notif1.registerDeviceTokenAsync({
          uid: "uid_alice",
          deviceId: "dev_1",
          token: "fcm_token_alpha_111111111111",
          platform: "android",
          nowMs: 1000,
        })
      ).ok,
      true
    );
    assert.equal(
      (
        await notif1.registerDeviceTokenAsync({
          uid: "uid_alice",
          deviceId: "dev_2",
          token: "fcm_token_beta_2222222222222",
          platform: "android",
          nowMs: 2000,
        })
      ).ok,
      true
    );
    // 3rd device evicts oldest (dev_1).
    assert.equal(
      (
        await notif1.registerDeviceTokenAsync({
          uid: "uid_alice",
          deviceId: "dev_3",
          token: "fcm_token_gamma_333333333333",
          platform: "web",
          nowMs: 3000,
        })
      ).ok,
      true
    );
    assert.equal(
      (
        await notif1.registerDeviceTokenAsync({
          uid: "uid_bob",
          deviceId: "bob_1",
          token: "fcm_token_bob_44444444444444",
          platform: "android",
          nowMs: 3500,
        })
      ).ok,
      true
    );

    await notif1.updatePreferencesAsync("uid_bob", { announcements: false }, 4000);

    // Simulated restart.
    const notif2 = new NotificationInfrastructureService({
      configStore,
      notificationRepo: repos.notifications,
    });
    const aliceDevices = await notif2.listUserDevicesAsync("uid_alice");
    assert.equal(aliceDevices.length, 2);
    assert.equal(aliceDevices.some((d) => d.deviceId === "dev_1"), false);
    assert.ok(aliceDevices[0].token.includes("...")); // Masked

    const dispatchRes = await notif2.dispatch(
      {
        target: { mode: "broadcast_active_devices" },
        category: "announcements",
        title: "Welcome to Phase 2",
        body: "Durable storage is ready.",
      },
      5000
    );
    assert.equal(dispatchRes.ok, true);
    assert.equal(dispatchRes.skippedUsers, 1); // Bob opted out
    assert.equal(dispatchRes.queuedUnconfiguredUsers, 1); // Alice queued cleanly

    const aliceHistory = await notif2.getHistoryAsync("uid_alice", 10);
    assert.equal(aliceHistory.length, 1);
    assert.equal(await notif2.markReadAsync("uid_bob", aliceHistory[0].notificationId), false);
    assert.equal(await notif2.markReadAsync("uid_alice", aliceHistory[0].notificationId), true);

    // Removing last device removes UID from broadcast target index.
    assert.equal(await notif2.removeDeviceTokenAsync("uid_bob", "bob_1"), true);
    assert.deepEqual(await repos.notifications.listBroadcastTargetUids(20), ["uid_alice"]);
  });
});

describe("Phase 2 — Cloudflare Worker SQLite Durable Object Quota Ledger", () => {
  it("enforces atomic quota reservations, overnight UTC rollover safety, and fallback when unbound", async () => {
    const sql = createInMemorySqlStorage();
    const ledger = new QuotaLedgerDurableObject({ storage: { sql } });
    const namespace = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (input: string | Request, init?: RequestInit) =>
          ledger.fetch(new Request(typeof input === "string" ? input : input.url, init)),
      }),
    };

    const day1Ms = Date.UTC(2026, 5, 10, 23, 59, 55);
    const day2Ms = Date.UTC(2026, 5, 11, 0, 0, 5);

    const [r1, r2, r3] = await Promise.all([
      reserveWorkerQuotaDistributed({ uid: "u1", dailyLimit: 2, monthlyLimit: 10, nowMs: day1Ms, ledgerNamespace: namespace }),
      reserveWorkerQuotaDistributed({ uid: "u1", dailyLimit: 2, monthlyLimit: 10, nowMs: day1Ms, ledgerNamespace: namespace }),
      reserveWorkerQuotaDistributed({ uid: "u1", dailyLimit: 2, monthlyLimit: 10, nowMs: day1Ms, ledgerNamespace: namespace }),
    ]);
    assert.equal([r1, r2, r3].filter((r) => r.ok).length, 2);
    assert.equal([r1, r2, r3].filter((r) => !r.ok).length, 1);

    const okHandles = [r1, r2, r3].filter((r) => r.ok);
    // Commit first after midnight -> must charge day1 bucket, not day2.
    await okHandles[0].commit();
    await okHandles[1].release();

    const day2Check = await reserveWorkerQuotaDistributed({
      uid: "u1",
      dailyLimit: 1,
      monthlyLimit: 2,
      nowMs: day2Ms,
      ledgerNamespace: namespace,
    });
    assert.equal(day2Check.ok, true);
    assert.equal(day2Check.distributed, true);
    if (day2Check.ok) await day2Check.commit();

    // Monthly limit of 2 is now exhausted across day1 (1) + day2 (1).
    const monthlyExhausted = await reserveWorkerQuotaDistributed({
      uid: "u1",
      dailyLimit: 5,
      monthlyLimit: 2,
      nowMs: day2Ms,
      ledgerNamespace: namespace,
    });
    assert.equal(monthlyExhausted.ok, false);
    if (!monthlyExhausted.ok) {
      assert.equal(monthlyExhausted.scope, "monthly");
    }

    // Without binding, transparently falls back to isolate-local tracker.
    const fallback = await reserveWorkerQuotaDistributed({
      uid: "u_fallback",
      dailyLimit: 2,
      monthlyLimit: 5,
      nowMs: day2Ms,
    });
    assert.equal(fallback.ok, true);
    assert.equal(fallback.distributed, false);
    if (fallback.ok) await fallback.release();
  });
});
