import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  CentralConfigStore,
  isSafeActionLink,
} from "../server/config/configStore";
import { ServerQuotaService } from "../server/quota/quotaService";
import { RewardedAdService } from "../server/ads/rewardService";
import {
  SecureUploadService,
  sniffFileMimeType,
} from "../server/uploads/uploadService";
import {
  maskPushToken,
  NotificationInfrastructureService,
  sanitizeNotificationMetadata,
} from "../server/notifications/notificationService";
import {
  logStructured,
  redactSecrets,
} from "../server/reliability/providerReliability";
import { deriveCanonicalProviderKey } from "../server/providers/universalProxy";
import {
  reserveWorkerQuota,
  resetWorkerQuotaTrackerForTests,
} from "../workers/jarvis-managed-ai/src/quotaTracker";

function signRewardHmac(
  secret: string,
  sessionId: string,
  uid: string,
  nonce: string,
  txId: string
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${sessionId}:${uid}:${nonce}:${txId}`)
    .digest("hex");
}

test("Upload security: rejects invalid UTF-8 text, symlink replacement, expired file downloads, and delimiter-collided HMAC", (t) => {
  const invalidUtf8 = Buffer.from([0xc3, 0x28, 0x61, 0x62]);
  assert.equal(sniffFileMimeType(invalidUtf8, "text/plain"), null);
  assert.equal(sniffFileMimeType(Buffer.from("hello utf8", "utf8"), "text/plain"), "text/plain");

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-sec-upload-"));
  try {
    const cfgStore = new CentralConfigStore();
    cfgStore.applyAdminPatch({ uploads: { tempTtlSeconds: 300, signedUrlTtlSeconds: 3600 } }, "admin-1");
    const service = new SecureUploadService({
      rootDir: tempRoot,
      configStore: cfgStore,
      signingSecretProvider: () => "test-upload-signing-secret-123456",
    });

    const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
    const stored = service.storeUpload({
      ownerUid: "userA",
      fileName: "note.txt",
      claimedMimeType: "text/plain",
      content: Buffer.from("secret note", "utf8"),
      kind: "temp_upload",
      nowMs: t0,
    });
    assert.equal(stored.ok, true);
    if (!stored.ok) return;

    const url = new URL(`https://example.test${stored.downloadUrl}`);
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig") || "";

    // Before expiry: allowed
    const okDownload = service.verifySignedDownload({
      fileId: stored.metadata.fileId,
      uid: "userA",
      exp,
      sig,
      nowMs: t0 + 10_000,
    });
    assert.equal(okDownload.ok, true);

    // Non-integer exp rejected
    const floatExp = service.verifySignedDownload({
      fileId: stored.metadata.fileId,
      uid: "userA",
      exp: exp + 0.5,
      sig,
      nowMs: t0 + 10_000,
    });
    assert.equal(floatExp.ok, false);
    assert.equal(floatExp.statusCode, 403);

    // After file TTL expires (even while signed URL TTL is still valid): returns 410
    const expiredDownload = service.verifySignedDownload({
      fileId: stored.metadata.fileId,
      uid: "userA",
      exp,
      sig,
      nowMs: t0 + 301_000,
    });
    assert.equal(expiredDownload.ok, false);
    assert.equal(expiredDownload.statusCode, 410);

    // Symlink swap protection
    const stored2 = service.storeUpload({
      ownerUid: "userB",
      fileName: "doc.txt",
      claimedMimeType: "text/plain",
      content: Buffer.from("safe data", "utf8"),
      kind: "document",
      nowMs: t0,
    });
    assert.equal(stored2.ok, true);
    if (!stored2.ok) return;

    const secretTarget = path.join(tempRoot, "outside-secret.txt");
    fs.writeFileSync(secretTarget, "safe data", "utf8");
    const targetPath = path.join(tempRoot, "userB", `${stored2.metadata.fileId}.txt`);
    const url2 = new URL(`https://example.test${stored2.downloadUrl}`);

    let usedLstatStub = false;
    const originalLstatSync = fs.lstatSync;
    let lstatMock: { mock: { restore: () => void } } | null = null;
    try {
      fs.unlinkSync(targetPath);
      fs.symlinkSync(secretTarget, targetPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) {
        // Unprivileged Windows environments cannot create file symlinks without Developer Mode.
        // Verify SecureUploadService's symlink guard directly via lstatSync on the exact target path.
        usedLstatStub = true;
        t.diagnostic(
          `OS symlink creation denied (${code}) on Windows; verified symlink-rejection guard via lstatSync stub.`
        );
        lstatMock = t.mock.method(
          fs,
          "lstatSync",
          ((p: fs.PathLike, opts?: fs.StatSyncOptions) => {
            if (path.resolve(String(p)) === path.resolve(targetPath)) {
              return {
                isSymbolicLink: () => true,
                isDirectory: () => false,
                isFile: () => false,
              } as fs.Stats;
            }
            return (originalLstatSync as (...args: unknown[]) => fs.Stats)(p, opts);
          }) as typeof fs.lstatSync
        );
      } else {
        throw err;
      }
    }

    try {
      const symlinkRes = service.verifySignedDownload({
        fileId: stored2.metadata.fileId,
        uid: "userB",
        exp: Number(url2.searchParams.get("exp")),
        sig: url2.searchParams.get("sig") || "",
        nowMs: t0 + 10_000,
      });
      assert.equal(symlinkRes.ok, false);
      assert.equal(symlinkRes.statusCode, 403);
    } finally {
      if (usedLstatStub && lstatMock) {
        lstatMock.mock.restore();
      }
    }
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Reward security: concurrent verify race, active session cap, colon txId rejection, and kill-switch recheck", async () => {
  const secret = "test-reward-secret-987654321";
  const cfgStore = new CentralConfigStore();
  cfgStore.applyAdminPatch(
    {
      featureFlags: { rewardedAdsEnabled: true },
      ads: {
        providerMode: "ssv_hmac",
        enabled: true,
        maxRewardsPerDay: 1,
        cooldownSeconds: 60,
        rewardRequestsPerCompletion: 10,
      },
    },
    "owner-1"
  );
  const quotaService = new ServerQuotaService(cfgStore);
  const adsService = new RewardedAdService({
    configStore: cfgStore,
    quotaService,
    signingSecretProvider: () => secret,
  });

  const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
  const s1 = adsService.issueSession("user1", t0);
  const s2 = adsService.issueSession("user1", t0);
  const s3 = adsService.issueSession("user1", t0);
  const s4 = adsService.issueSession("user1", t0);
  assert.equal(s1.ok && s2.ok && s3.ok, true);
  assert.equal(s4.ok, false);
  if (!s1.ok || !s2.ok || !s3.ok) return;

  // Colon in transactionId rejected
  const colonRes = await adsService.verifyAndGrantReward({
    uid: "user1",
    sessionId: s1.session.sessionId,
    transactionId: "bad:tx:id:1234",
    signature: signRewardHmac(secret, s1.session.sessionId, "user1", s1.session.nonce, "bad:tx:id:1234"),
    nowMs: t0,
  });
  assert.equal(colonRes.ok, false);
  assert.equal(colonRes.statusCode, 400);

  // Concurrent claims on two valid sessions with maxRewardsPerDay=1: only one succeeds
  const [r1, r2] = await Promise.all([
    adsService.verifyAndGrantReward({
      uid: "user1",
      sessionId: s1.session.sessionId,
      transactionId: "tx_concurrent_0001",
      signature: signRewardHmac(secret, s1.session.sessionId, "user1", s1.session.nonce, "tx_concurrent_0001"),
      nowMs: t0 + 1000,
    }),
    adsService.verifyAndGrantReward({
      uid: "user1",
      sessionId: s2.session.sessionId,
      transactionId: "tx_concurrent_0002",
      signature: signRewardHmac(secret, s2.session.sessionId, "user1", s2.session.nonce, "tx_concurrent_0002"),
      nowMs: t0 + 1000,
    }),
  ]);
  const successes = [r1, r2].filter((r) => r.ok);
  assert.equal(successes.length, 1);
  assert.equal((await quotaService.getStatus("user1", "user", t0 + 1000)).dailyRewardBonus, 10);

  // Disabling ads blocks verifying an already-issued session
  cfgStore.applyAdminPatch({ ads: { enabled: false } }, "owner-1");
  const blocked = await adsService.verifyAndGrantReward({
    uid: "user1",
    sessionId: s3.session.sessionId,
    transactionId: "tx_after_disable_003",
    signature: signRewardHmac(secret, s3.session.sessionId, "user1", s3.session.nonce, "tx_after_disable_003"),
    nowMs: t0 + 86_400_000,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.statusCode, 503);
});

test("Quota security: overnight UTC commit isolation, composite provider:model key, and read-only getStatus", async () => {
  const cfgStore = new CentralConfigStore();
  const quota = new ServerQuotaService(cfgStore);

  // Read-only status should not allocate map entries for unknown UIDs
  const emptyStatus = await quota.getStatus("ghost-uid", "user", Date.UTC(2026, 5, 1, 10, 0, 0));
  assert.equal(emptyStatus.dailyUsed, 0);
  const internalUsersMap = (quota as unknown as { users: Map<string, unknown> }).users;
  assert.equal(internalUsersMap.has("ghost-uid"), false);

  // Composite provider:model tracking prevents cross-provider collision
  const day1Late = Date.UTC(2026, 5, 1, 23, 59, 50);
  const rA = await quota.reserveQuota({
    uid: "u-comp",
    tier: "user",
    providerId: "groq",
    modelId: "shared-model",
    requestId: "req-a",
    nowMs: day1Late,
  });
  assert.equal(rA.ok, true);
  if (!rA.ok) return;

  const rB = await quota.reserveQuota({
    uid: "u-comp",
    tier: "user",
    providerId: "openrouter",
    modelId: "shared-model",
    requestId: "req-b",
    nowMs: day1Late,
  });
  assert.equal(rB.ok, true);
  if (!rB.ok) return;

  // Roll over to day 2 before committing day-1 reservation rA
  const day2Early = Date.UTC(2026, 5, 2, 0, 0, 5);
  await quota.getStatus("u-comp", "user", day2Early);
  await quota.commitQuota({
    uid: "u-comp",
    reservationId: rA.reservation.reservationId,
    nowMs: day2Early,
  });
  await quota.commitQuota({
    uid: "u-comp",
    reservationId: rB.reservation.reservationId,
    nowMs: day2Early,
  });

  const day2Status = await quota.getStatus("u-comp", "user", day2Early);
  assert.equal(day2Status.dailyUsed, 0);
  assert.equal(day2Status.activeReservations, 0);

  // New day-2 reservation records under composite key
  const rDay2 = await quota.reserveQuota({
    uid: "u-comp",
    tier: "user",
    providerId: "groq",
    modelId: "shared-model",
    requestId: "req-c",
    nowMs: day2Early,
  });
  assert.equal(rDay2.ok, true);
  if (!rDay2.ok) return;
  await quota.commitQuota({ uid: "u-comp", reservationId: rDay2.reservation.reservationId, nowMs: day2Early });
  const after = await quota.getStatus("u-comp", "user", day2Early);
  assert.equal(after.byModelToday["groq:shared-model"], 1);
  assert.equal(after.byModelToday["openrouter:shared-model"], undefined);
});

test("Central config security: blocks prototype keys, auto-disables ads in blocked mode, rejects credential URLs, drops invalid dates", () => {
  assert.equal(isSafeActionLink("https://user:pass@example.com/path"), undefined);
  assert.equal(isSafeActionLink("https://example.com/path"), "https://example.com/path");

  const cfg = new CentralConfigStore();
  const patchPayload = JSON.parse(
    '{"providers":{"limits":{"__proto__":{"requestsPerMinute":1},"constructor":{"requestsPerMinute":1}}},"appUpdate":{"latestVersion":"not-a-semver","downloadUrl":"https://u:p@evil.example/app.apk"},"announcements":[{"id":"bad1","title":"Bad Date","body":"Should not show","startsAt":"invalid-date","active":true},{"id":"ok1","title":"Valid","body":"Visible","active":true}]}'
  );
  const res = cfg.applyAdminPatch(patchPayload, "owner-1");
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.equal(Object.prototype.hasOwnProperty.call(res.config.providers.limits, "__proto__"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(res.config.providers.limits, "constructor"), false);
  assert.equal(res.config.appUpdate.latestVersion, "");
  assert.equal(
    res.config.appUpdate.downloadUrl,
    "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest"
  );

  const pub = cfg.getPublicPayload();
  assert.deepEqual(
    pub.announcements.map((a) => a.id),
    ["ok1"]
  );

  // Switching providerMode into blocked mode auto-disables ads when enabled is omitted
  const enableOk = cfg.applyAdminPatch(
    { ads: { providerMode: "ssv_hmac", enabled: true } },
    "owner-1"
  );
  assert.equal(enableOk.ok, true);
  const blockedPatch = cfg.applyAdminPatch(
    { ads: { providerMode: "adsense_policy_blocked" } },
    "owner-1"
  );
  assert.equal(blockedPatch.ok, true);
  if (blockedPatch.ok) {
    assert.equal(blockedPatch.config.ads.enabled, false);
  }
});

test("Notifications security: tighter token masking, metadata sanitization, and target uid validation", async () => {
  assert.equal(maskPushToken("12345678901234567890"), "1234...7890");
  const metaInput = JSON.parse(
    '{"__proto__":"evil","constructor":"evil","valid_key":"  ok  ","bad key!":"drop","num":123}'
  );
  assert.deepEqual(sanitizeNotificationMetadata(metaInput), { valid_key: "ok" });

  const service = new NotificationInfrastructureService();
  const badTarget = await service.dispatch({
    target: { mode: "user", uid: "   " },
    category: "announcements",
    title: "Hi",
    body: "There",
  });
  assert.equal(badTarget.ok, false);
});

test("Reliability & proxy security: extended secret redaction, canonical host provider derivation, and worker UTC commit safety", () => {
  const sample =
    'ya29.a0AfH6SMBx123456789 ghp_1234567890abcdef AKIA1234567890ABCDEF {"apiKey":"my-json-secret"} -----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----';
  const redacted = redactSecrets(sample);
  assert.equal(redacted.includes("ya29."), false);
  assert.equal(redacted.includes("ghp_"), false);
  assert.equal(redacted.includes("AKIA"), false);
  assert.equal(redacted.includes("my-json-secret"), false);
  assert.equal(redacted.includes("BEGIN PRIVATE KEY"), false);

  const captured: string[] = [];
  const origWarn = console.warn;
  console.warn = (msg: string) => captured.push(String(msg));
  try {
    logStructured("warn", "audit_test", {
      nested: { token: "should-hide", detail: "Authorization: Bearer super-secret-token" },
    });
  } finally {
    console.warn = origWarn;
  }
  assert.equal(captured[0].includes("should-hide"), false);
  assert.equal(captured[0].includes("super-secret-token"), false);

  assert.equal(
    deriveCanonicalProviderKey({
      url: "https://api.groq.com/openai/v1/chat/completions",
      providerId: "fake-provider",
    }),
    "groq"
  );
  assert.equal(
    deriveCanonicalProviderKey({
      serverAuthKind: "cloudflare_env",
      providerId: "fake-provider",
    }),
    "cloudflare"
  );

  // Worker overnight UTC commit safety
  resetWorkerQuotaTrackerForTests();
  const day1 = Date.UTC(2026, 5, 1, 23, 59, 55);
  const day2 = Date.UTC(2026, 5, 2, 0, 0, 10);
  const w1 = reserveWorkerQuota({ uid: "wu1", dailyLimit: 1, monthlyLimit: 10, nowMs: day1 });
  assert.equal(w1.ok, true);
  if (!w1.ok) return;
  const w2 = reserveWorkerQuota({ uid: "wu1", dailyLimit: 1, monthlyLimit: 10, nowMs: day2 });
  assert.equal(w2.ok, true);
  if (!w2.ok) return;
  // Committing day-1 reservation after rollover must NOT consume day-2 daily quota
  w1.commit();
  w2.release();
  const w3 = reserveWorkerQuota({ uid: "wu1", dailyLimit: 1, monthlyLimit: 10, nowMs: day2 });
  assert.equal(w3.ok, true);
  if (w3.ok) w3.release();
});
