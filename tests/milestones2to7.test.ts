import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  isAdminFirebaseCaller,
  OFFICIAL_OWNER_EMAIL,
  OFFICIAL_OWNER_UID,
} from "../server/auth/firebaseAdminAuth";
import { RewardedAdService } from "../server/ads/rewardService";
import { CentralConfigStore } from "../server/config/configStore";
import {
  NotificationInfrastructureService,
  type PushDispatchAdapter,
} from "../server/notifications/notificationService";
import { getUtcQuotaBucket, ServerQuotaService } from "../server/quota/quotaService";
import {
  executeWithRetry,
  normalizeApiError,
  parseRetryAfterSeconds,
  ProviderCircuitBreakerRegistry,
  redactSecrets,
  resolveRequestId,
  selectAvailableFallbackProviders,
} from "../server/reliability/providerReliability";
import { SecureUploadService, sniffFileMimeType } from "../server/uploads/uploadService";
import {
  generateWorkerRequestId,
  reserveWorkerQuota,
  resetWorkerQuotaTrackerForTests,
} from "../workers/jarvis-managed-ai/src/quotaTracker";

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const FAKE_PE_EXE_BYTES = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);

describe("Milestone 2 — Central Config Architecture & Admin Auth", () => {
  it("bumps configVersion, hides admin quotas from public callers, and enforces AdSense policy invariant", () => {
    const store = new CentralConfigStore();
    const publicBefore = store.getPublicPayload({ isAdmin: false });
    assert.equal(publicBefore.schemaVersion, 2);
    assert.equal(publicBefore.configVersion, "2.0.0");
    assert.equal(publicBefore.quotas.admin, undefined);

    // Must refuse enabling rewarded ads while AdSense policy block is active.
    const blocked = store.applyAdminPatch(
      { ads: { enabled: true, providerMode: "adsense_policy_blocked" } },
      OFFICIAL_OWNER_UID
    );
    assert.equal(blocked.ok, false);

    // Valid update bumps version and sanitizes unsafe announcement deep links.
    const updated = store.applyAdminPatch(
      {
        maintenance: { enabled: true, message: "Scheduled upgrade." },
        featureFlags: { announcementsEnabled: true },
        announcements: [
          {
            id: "ann-1",
            title: "Hello",
            body: "Safe link test",
            severity: "info",
            active: true,
            actionDeepLink: "javascript:alert(1)",
          },
          {
            id: "ann-2",
            title: "Update",
            body: "Valid deep link",
            severity: "warning",
            active: true,
            actionDeepLink: "jarvis://settings/updates",
          },
        ],
      },
      OFFICIAL_OWNER_UID
    );
    assert.equal(updated.ok, true);
    const after = store.getPublicPayload({ isAdmin: true });
    assert.equal(after.configVersion, "2.0.1");
    assert.ok(after.quotas.admin);
    assert.equal(after.announcements[0].actionDeepLink, undefined);
    assert.equal(after.announcements[1].actionDeepLink, "jarvis://settings/updates");
  });

  it("enforces verified email + exact Owner UID & lowercase email in Express admin check", () => {
    assert.equal(
      isAdminFirebaseCaller({
        uid: OFFICIAL_OWNER_UID,
        email: OFFICIAL_OWNER_EMAIL.toUpperCase(),
        isAnonymous: false,
        emailVerified: true,
      }),
      true
    );
    assert.equal(
      isAdminFirebaseCaller({
        uid: OFFICIAL_OWNER_UID,
        email: OFFICIAL_OWNER_EMAIL,
        isAnonymous: false,
        emailVerified: false,
      }),
      false
    );
    assert.equal(
      isAdminFirebaseCaller({
        uid: "someone-else",
        email: OFFICIAL_OWNER_EMAIL,
        isAnonymous: false,
        emailVerified: true,
      }),
      false
    );
    assert.equal(
      isAdminFirebaseCaller({
        uid: OFFICIAL_OWNER_UID,
        email: OFFICIAL_OWNER_EMAIL,
        isAnonymous: true,
        emailVerified: true,
      }),
      false
    );
  });
});

describe("Milestone 3 — Server-Side Atomic Quota & UTC Rollover", () => {
  it("prevents concurrent race over-allocation, rolls back failed requests, and rolls over at UTC midnight", async () => {
    const store = new CentralConfigStore();
    store.applyAdminPatch(
      {
        quotas: {
          user: { dailyRequests: 2, monthlyRequests: 5, requestsPerMinute: 20 },
        },
        models: {
          availability: [{ modelId: "m-cap", providerId: "groq", enabled: true, minTier: "user", dailySoftCap: 2 }],
        },
      },
      OFFICIAL_OWNER_UID
    );

    const quota = new ServerQuotaService(store);
    const day1Ms = Date.UTC(2026, 5, 10, 23, 50, 0);

    // Fire 5 concurrent reservations when limit is 2 -> exactly 2 must succeed!
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        quota.reserveQuota({
          uid: "user-race",
          tier: "user",
          providerId: "groq",
          modelId: "m-cap",
          requestId: `req_race_${i}`,
          nowMs: day1Ms,
        })
      )
    );
    const accepted = results.filter((r) => r.ok);
    const rejected = results.filter((r) => !r.ok);
    assert.equal(accepted.length, 2);
    assert.equal(rejected.length, 3);
    assert.equal(rejected[0].ok, false);
    if (!rejected[0].ok) {
      assert.equal(rejected[0].statusCode, 429);
      assert.equal(rejected[0].payload.code, "quota_exceeded");
    }

    // Commit one with tokens; release the other due to upstream failure.
    if (accepted[0].ok && accepted[1].ok) {
      await quota.commitQuota({
        uid: "user-race",
        reservationId: accepted[0].reservation.reservationId,
        promptTokens: 120,
        completionTokens: 80,
        nowMs: day1Ms,
      });
      await quota.releaseQuota({
        uid: "user-race",
        reservationId: accepted[1].reservation.reservationId,
        errorCode: "http_503",
        nowMs: day1Ms,
      });
    }

    const statusDay1 = await quota.getStatus("user-race", "user", day1Ms);
    assert.equal(statusDay1.dailyUsed, 1);
    assert.equal(statusDay1.dailyRemaining, 1);
    assert.equal(statusDay1.tokensUsedToday, 200);

    const history = await quota.getHistory("user-race");
    assert.equal(history.length, 2);
    assert.equal(history.some((h) => h.status === "failed_upstream"), true);

    // Advance past UTC midnight -> daily counters reset, monthly persists.
    const day2Ms = Date.UTC(2026, 5, 11, 0, 5, 0);
    assert.notEqual(getUtcQuotaBucket(day1Ms).dateKey, getUtcQuotaBucket(day2Ms).dateKey);
    const statusDay2 = await quota.getStatus("user-race", "user", day2Ms);
    assert.equal(statusDay2.dailyUsed, 0);
    assert.equal(statusDay2.monthlyUsed, 1);
  });
});

describe("Milestone 4 — Rewarded Ads Verification & Replay Protection", () => {
  it("blocks AdSense mode, verifies HMAC SSV claims, prevents replay, caps daily rewards, and credits quota", async () => {
    const store = new CentralConfigStore();
    const quota = new ServerQuotaService(store);
    const secret = "unit-test-reward-signing-secret-12345";
    const rewards = new RewardedAdService({
      configStore: store,
      quotaService: quota,
      signingSecretProvider: () => secret,
    });

    // Default mode is adsense_policy_blocked -> must refuse session creation.
    const blocked = rewards.issueSession("u1");
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.statusCode, 503);

    // Enable server-verifiable HMAC mode.
    store.applyAdminPatch(
      {
        featureFlags: { rewardedAdsEnabled: true },
        ads: {
          providerMode: "ssv_hmac",
          enabled: true,
          rewardRequestsPerCompletion: 15,
          maxRewardsPerDay: 1,
          cooldownSeconds: 0,
        },
      },
      OFFICIAL_OWNER_UID
    );

    const issued = rewards.issueSession("u1");
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    const txId = "tx_verified_0001";
    const badSig = await rewards.verifyAndGrantReward({
      uid: "u1",
      sessionId: issued.session.sessionId,
      transactionId: txId,
      signature: "0".repeat(64),
    });
    assert.equal(badSig.ok, false);
    assert.equal(badSig.statusCode, 403);

    const validSig = crypto
      .createHmac("sha256", secret)
      .update(`${issued.session.sessionId}:u1:${issued.session.nonce}:${txId}`)
      .digest("hex");

    const granted = await rewards.verifyAndGrantReward({
      uid: "u1",
      sessionId: issued.session.sessionId,
      transactionId: txId,
      signature: validSig,
    });
    assert.equal(granted.ok, true);
    assert.equal(granted.bonusBalanceToday, 15);

    const quotaAfter = await quota.getStatus("u1", "user");
    assert.equal(quotaAfter.dailyRewardBonus, 15);

    // Replay with same txId & session must be rejected!
    const replay = await rewards.verifyAndGrantReward({
      uid: "u1",
      sessionId: issued.session.sessionId,
      transactionId: txId,
      signature: validSig,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.statusCode, 409);

    // Daily reward cap reached (maxRewardsPerDay: 1).
    const capHit = rewards.issueSession("u1");
    assert.equal(capHit.ok, false);
    if (!capHit.ok) assert.equal(capHit.statusCode, 429);
  });
});

describe("Milestone 5 — Secure Upload Validation & Signed Downloads", () => {
  it("rejects spoofed magic bytes and extension mismatch, enforces UID isolation and signed URL expiry", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-upl-test-"));
    const store = new CentralConfigStore();
    const service = new SecureUploadService({
      rootDir: tmpDir,
      configStore: store,
      signingSecretProvider: () => "unit-test-upload-signing-secret-999",
    });

    try {
      // Executable disguised as .png must be rejected by magic bytes.
      assert.equal(sniffFileMimeType(FAKE_PE_EXE_BYTES, "image/png"), null);
      const spoofed = service.storeUpload({
        ownerUid: "alice",
        fileName: "avatar.png",
        claimedMimeType: "image/png",
        content: FAKE_PE_EXE_BYTES,
      });
      assert.equal(spoofed.ok, false);
      if (!spoofed.ok) assert.equal(spoofed.statusCode, 415);

      // Valid PNG bytes saved as .jpg (extension mismatch) must be rejected.
      const mismatch = service.storeUpload({
        ownerUid: "alice",
        fileName: "photo.jpg",
        claimedMimeType: "image/jpeg",
        content: VALID_PNG_BYTES,
      });
      assert.equal(mismatch.ok, false);

      // Valid PNG upload succeeds.
      const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
      const saved = service.storeUpload({
        ownerUid: "alice",
        fileName: "../evil/path/photo.png",
        claimedMimeType: "image/png",
        content: VALID_PNG_BYTES,
        nowMs,
      });
      assert.equal(saved.ok, true);
      if (!saved.ok) return;

      assert.equal(saved.metadata.sanitizedName, "photo.png");
      // UID isolation: bob cannot list or delete alice's file.
      assert.equal(service.listUserUploads("bob").length, 0);
      assert.equal(service.deleteUpload(saved.metadata.fileId, "bob"), false);

      const urlObj = new URL(`http://localhost${saved.downloadUrl}`);
      const exp = Number(urlObj.searchParams.get("exp"));
      const sig = urlObj.searchParams.get("sig") || "";

      // Valid signature works before expiry.
      const okDl = service.verifySignedDownload({
        fileId: saved.metadata.fileId,
        uid: "alice",
        exp,
        sig,
        nowMs: nowMs + 10_000,
      });
      assert.equal(okDl.ok, true);

      // Tampered signature or expired URL rejected.
      const badDl = service.verifySignedDownload({
        fileId: saved.metadata.fileId,
        uid: "bob",
        exp,
        sig,
        nowMs: nowMs + 10_000,
      });
      assert.equal(badDl.ok, false);

      const expiredDl = service.verifySignedDownload({
        fileId: saved.metadata.fileId,
        uid: "alice",
        exp,
        sig,
        nowMs: nowMs + 600_000,
      });
      assert.equal(expiredDl.ok, false);

      // Cleanup deletes expired files.
      const removed = service.cleanupExpiredUploads(Date.parse(saved.metadata.expiresAt) + 1);
      assert.equal(removed, 1);
      assert.equal(service.listUserUploads("alice").length, 0);
    } finally {
      service.resetForTests();
    }
  });
});

describe("Milestone 6 — Notification Infrastructure", () => {
  it("handles multi-device tokens, preferences, unsafe deep-link rejection, and invalid-token cleanup", async () => {
    const store = new CentralConfigStore();
    const unconfiguredSvc = new NotificationInfrastructureService({ configStore: store });
    unconfiguredSvc.registerDeviceToken({
      uid: "u1",
      deviceId: "dev-1",
      token: "fcm_token_example_1234567890",
      platform: "android",
    });

    // Rejects javascript: deep links.
    const badLink = await unconfiguredSvc.dispatch({
      target: { mode: "user", uid: "u1" },
      category: "announcements",
      title: "Bad",
      body: "Link",
      deepLink: "javascript:alert(1)",
    });
    assert.equal(badLink.ok, false);

    // Honestly queues when FCM is unconfigured (never fakes deliveredCount > 0).
    const queued = await unconfiguredSvc.dispatch({
      target: { mode: "user", uid: "u1" },
      category: "announcements",
      title: "Welcome",
      body: "New features ready.",
      deepLink: "jarvis://chat",
    });
    assert.equal(queued.ok, true);
    assert.equal(queued.fcmConfigured, false);
    assert.equal(queued.deliveredUsers, 0);
    assert.equal(queued.queuedUnconfiguredUsers, 1);

    // With configured adapter, cleans up invalid tokens & respects user opt-out.
    const mockAdapter: PushDispatchAdapter = {
      name: "test_fcm",
      isConfigured: true,
      async sendToTokens({ tokens }) {
        return {
          deliveredCount: tokens.includes("good_token_1234567890") ? 1 : 0,
          failedTokens: tokens.filter((t) => t.startsWith("stale_")),
        };
      },
    };
    const configuredSvc = new NotificationInfrastructureService({
      configStore: store,
      dispatchAdapter: mockAdapter,
    });
    configuredSvc.registerDeviceToken({
      uid: "u2",
      deviceId: "d-good",
      token: "good_token_1234567890",
      platform: "android",
    });
    configuredSvc.registerDeviceToken({
      uid: "u2",
      deviceId: "d-stale",
      token: "stale_token_1234567890",
      platform: "android",
    });

    const sent = await configuredSvc.dispatch({
      target: { mode: "user", uid: "u2" },
      category: "app_updates",
      title: "Update 1.3",
      body: "Bug fixes",
    });
    assert.equal(sent.deliveredUsers, 1);
    assert.equal(sent.cleanedInvalidTokens, 1);
    assert.equal(configuredSvc.listUserDevices("u2").length, 1);

    configuredSvc.updatePreferences("u2", { app_updates: false });
    const skipped = await configuredSvc.dispatch({
      target: { mode: "user", uid: "u2" },
      category: "app_updates",
      title: "Update 1.4",
      body: "Muted",
    });
    assert.equal(skipped.skippedUsers, 1);
  });
});

describe("Milestone 7 — Provider Reliability, Redaction & Worker Quota Tracker", () => {
  it("redacts secrets, traces request IDs, transitions circuit breaker, retries, and selects healthy fallbacks", async () => {
    const reqId = resolveRequestId("invalid id with spaces");
    assert.match(reqId, /^jarvis_[0-9a-f]{24}$/);
    assert.equal(resolveRequestId("client-trace-12345"), "client-trace-12345");

    const redacted = redactSecrets(
      "Authorization: Bearer abc.def.ghi api_key=supersecret gsk_1234567890abcdef"
    );
    assert.equal(redacted.includes("abc.def.ghi"), false);
    assert.equal(redacted.includes("supersecret"), false);
    assert.equal(redacted.includes("gsk_1234567890abcdef"), false);

    assert.equal(parseRetryAfterSeconds("5"), 5);
    const normalized = normalizeApiError({
      message: "Failed with gsk_1234567890abcdef",
      code: "upstream_error",
      statusCode: 503,
      requestId: reqId,
    });
    assert.equal(normalized.retryable, true);
    assert.equal(normalized.error.includes("gsk_1234567890abcdef"), false);

    const breaker = new ProviderCircuitBreakerRegistry({
      failureThreshold: 2,
      cooldownMs: 5_000,
    });
    const t0 = 100_000;
    breaker.recordFailure("groq", t0);
    assert.equal(breaker.canExecute("groq", t0), true);
    breaker.recordFailure("groq", t0 + 10);
    assert.equal(breaker.canExecute("groq", t0 + 20), false);
    assert.deepEqual(
      selectAvailableFallbackProviders({
        requestedOrder: ["groq", "gemini", "openrouter"],
        enabledProviders: ["groq", "gemini", "openrouter"],
        breaker,
        nowMs: t0 + 20,
      }),
      ["gemini", "openrouter"]
    );
    // After cooldown expires -> half_open -> success closes circuit.
    assert.equal(breaker.canExecute("groq", t0 + 6_000), true);
    breaker.recordSuccess("groq", 120, t0 + 6_010);
    assert.equal(breaker.getSnapshot("groq", t0 + 6_020).circuitState, "closed");

    let attempts = 0;
    const retried = await executeWithRetry({
      maxRetries: 2,
      baseDelayMs: 1,
      sleepFn: async () => {},
      fn: async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("transient");
        return "ok";
      },
    });
    assert.equal(retried, "ok");
    assert.equal(attempts, 3);
  });

  it("tracks Cloudflare Worker isolate UTC quota and releases failed reservations", () => {
    resetWorkerQuotaTrackerForTests();
    assert.match(generateWorkerRequestId(), /^jarvis_w_[0-9a-f]{20}$/);
    const r1 = reserveWorkerQuota({ uid: "w-user", dailyLimit: 1, monthlyLimit: 5 });
    assert.equal(r1.ok, true);
    if (!r1.ok) return;

    // Concurrent second request blocked while first is active.
    const r2 = reserveWorkerQuota({ uid: "w-user", dailyLimit: 1, monthlyLimit: 5 });
    assert.equal(r2.ok, false);

    // Releasing failed upstream call restores slot!
    r1.release();
    const r3 = reserveWorkerQuota({ uid: "w-user", dailyLimit: 1, monthlyLimit: 5 });
    assert.equal(r3.ok, true);
    if (r3.ok) r3.commit();

    // After commit, daily limit is enforced.
    const r4 = reserveWorkerQuota({ uid: "w-user", dailyLimit: 1, monthlyLimit: 5 });
    assert.equal(r4.ok, false);
    resetWorkerQuotaTrackerForTests();
  });
});
