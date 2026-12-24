import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import express from "express";
import { getFirebaseAdminAuth } from "../server/auth/firebaseAdminAuth";
import { CentralConfigStore } from "../server/config/configStore";
import { createGeminiRouter } from "../server/gemini/routes";
import { createImageRouter } from "../server/image/routes";
import {
  assertSafeHttpsEndpoint,
  executeCloudflareImageGeneration,
  setCloudflareFetchForTests,
  testCloudflareImageConnection,
} from "../server/image/cloudflareImageEngine";
import {
  executeSafeUniversalProxy,
  setUniversalProxyFetchForTests,
} from "../server/providers/universalProxy";
import { ServerQuotaService } from "../server/quota/quotaService";
import { RewardedAdService } from "../server/ads/rewardService";
import {
  assertSafeHttpsUrl,
  assertSafeResolvedHostname,
  isDisallowedIpAddress,
  setDnsLookupForTests,
} from "../server/security/ssrfGuard";
import { FakeFirestoreClient } from "../server/storage/fakeFirestoreClient";
import { getConfiguredUploadBinaryBackendMode } from "../server/storage/firebaseAdmin";
import { createFirestorePlatformRepositories } from "../server/storage/repositoryFactory";
import { SecureUploadService } from "../server/uploads/uploadService";
import {
  isAdminCaller,
  OFFICIAL_OWNER_EMAIL,
  OFFICIAL_OWNER_UID,
  resolveWorkerPlatformConfig,
} from "../workers/jarvis-managed-ai/src/platformConfig";
import { resolveCorsOrigin } from "../workers/jarvis-managed-ai/src/cors";

const savedEnv = {
  NODE_ENV: process.env.NODE_ENV,
  UPLOAD_SIGNING_SECRET: process.env.UPLOAD_SIGNING_SECRET,
  UPLOAD_STORAGE_BACKEND: process.env.UPLOAD_STORAGE_BACKEND,
  ALLOW_LOCAL_SANDBOX_UPLOADS: process.env.ALLOW_LOCAL_SANDBOX_UPLOADS,
};

function restoreEnv(): void {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

async function startTempServer(app: express.Express) {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function stubVerifyIdToken(
  map: Record<
    string,
    { uid: string; email?: string; email_verified?: boolean; provider?: string }
  >
): () => void {
  const adminAuth = getFirebaseAdminAuth() as unknown as {
    verifyIdToken: (token: string) => Promise<Record<string, unknown>>;
  };
  const original = adminAuth.verifyIdToken;
  adminAuth.verifyIdToken = async (token: string) => {
    const entry = map[token];
    if (!entry) throw new Error("Invalid test token");
    return {
      uid: entry.uid,
      email: entry.email || "",
      email_verified: entry.email_verified ?? true,
      firebase: { sign_in_provider: entry.provider || "google.com" },
    };
  };
  return () => {
    adminAuth.verifyIdToken = original;
  };
}

afterEach(() => {
  restoreEnv();
  setDnsLookupForTests(null);
  setUniversalProxyFetchForTests(null);
  setCloudflareFetchForTests(null);
});

describe("Phase 4A — Gemini and Image API quota, maintenance, and model enforcement", () => {
  it("enforces maintenance mode, model availability, quota commit/release, X-Request-Id, and zero double-charging on /api/gemini and /api/image", async () => {
    const fakeDb = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(fakeDb, {
      binaryBackend: "local_sandbox",
    });
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    const quotaService = new ServerQuotaService(configStore, repos.quota);

    // Restrict normal user daily quota to 2 requests so exhaustion and release are observable.
    const cfg = configStore.getConfig();
    const patchRes = configStore.applyAdminPatch(
      {
        quotas: {
          user: {
            ...cfg.quotas.user,
            dailyRequests: 2,
            requestsPerMinute: 10,
          },
        },
        models: {
          availability: [
            {
              providerId: "gemini",
              modelId: "blocked-gemini-model",
              enabled: false,
              minTier: "user",
              replacementModelId: "gemini-2.5-flash",
              reason: "Model disabled for maintenance.",
            },
          ],
        },
      },
      OFFICIAL_OWNER_UID
    );
    assert.equal(patchRes.ok, true);

    const restoreAuth = stubVerifyIdToken({
      "user-token": { uid: "u-phase4a", email: "user@example.com", email_verified: true },
      "admin-token": {
        uid: OFFICIAL_OWNER_UID,
        email: OFFICIAL_OWNER_EMAIL,
        email_verified: true,
      },
    });

    let shouldFailNextChat = false;
    let shouldFailNextStream = false;
    let imageCalls = 0;

    const app = express();
    app.use(express.json());
    app.use(
      "/api/gemini",
      createGeminiRouter({
        configStore,
        quotaService,
        engines: {
          generateChat: async () => {
            if (shouldFailNextChat) throw new Error("upstream boom");
            return {
              reply: "hello from gemini",
              modelId: "gemini-2.5-flash",
              providerId: "gemini",
              thoughtSummary: "",
            };
          },
          generateChatStream: async (params) => {
            if (shouldFailNextStream) throw new Error("stream boom");
            params.onMeta?.("gemini-2.5-flash");
            params.onChunk?.("streamed ");
            params.onChunk?.("ok");
            return {
              reply: "streamed ok",
              modelId: "gemini-2.5-flash",
              providerId: "gemini",
            };
          },
          executeImageGeneration: async () => {
            imageCalls += 1;
            return {
              dataUrl: "data:image/png;base64,iVBORw0KGgo=",
              mimeType: "image/png",
              caption: "ok",
              modelId: "gemini-image",
              mode: "generate",
              aspectRatio: "1:1",
            };
          },
          synthesizeTts: async () => ({
            audioDataUrl: "data:audio/wav;base64,AAAA",
            mimeType: "audio/wav",
          }),
        },
      })
    );
    app.use(
      "/api/image",
      createImageRouter({
        configStore,
        quotaService,
        engines: {
          executeGeminiImage: async () => {
            imageCalls += 1;
            return {
              dataUrl: "data:image/png;base64,iVBORw0KGgo=",
              mimeType: "image/png",
              caption: "ok",
              modelId: "gemini-image",
              mode: "generate",
              aspectRatio: "1:1",
            };
          },
          executeCloudflareImage: async () => {
            imageCalls += 1;
            return {
              dataUrl: "data:image/png;base64,iVBORw0KGgo=",
              mimeType: "image/png",
              caption: "cf ok",
              modelId: "@cf/black-forest-labs/flux-1-schnell",
              mode: "generate",
              aspectRatio: "1:1",
              providerId: "cloudflare",
            };
          },
        },
      })
    );

    const server = await startTempServer(app);
    try {
      // 1. Unauthenticated rejected (401)
      const unauth = await fetch(`${server.baseUrl}/api/gemini/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      assert.equal(unauth.status, 401);
      assert.ok(unauth.headers.get("x-request-id"));

      // 2. Disabled model rejected (403) without consuming quota
      const blockedModel = await fetch(`${server.baseUrl}/api/gemini/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
          "X-Request-Id": "req-blocked-model-1",
        },
        body: JSON.stringify({
          messages: [{ role: "user", content: "hi" }],
          preferredModelId: "blocked-gemini-model",
        }),
      });
      assert.equal(blockedModel.status, 403);
      assert.equal(blockedModel.headers.get("x-request-id"), "req-blocked-model-1");
      let status = await quotaService.getStatus("u-phase4a", "user");
      assert.equal(status.dailyUsed, 0);

      // 3. Failed chat releases reserved quota
      shouldFailNextChat = true;
      const failedChat = await fetch(`${server.baseUrl}/api/gemini/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      assert.ok(failedChat.status >= 500);
      status = await quotaService.getStatus("u-phase4a", "user");
      assert.equal(status.dailyUsed, 0);
      shouldFailNextChat = false;

      // 4. Failed stream releases reserved quota
      shouldFailNextStream = true;
      const failedStream = await fetch(`${server.baseUrl}/api/gemini/chat/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      assert.equal(failedStream.status, 200);
      const failedStreamBody = await failedStream.text();
      assert.match(failedStreamBody, /"type":"error"/);
      status = await quotaService.getStatus("u-phase4a", "user");
      assert.equal(status.dailyUsed, 0);
      shouldFailNextStream = false;

      // 5. Successful /api/gemini/chat consumes exactly 1 request
      const okChat = await fetch(`${server.baseUrl}/api/gemini/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      assert.equal(okChat.status, 200);
      status = await quotaService.getStatus("u-phase4a", "user");
      assert.equal(status.dailyUsed, 1);

      // 6. Successful /api/image/generate consumes exactly 1 request (no double charge)
      const okImg = await fetch(`${server.baseUrl}/api/image/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
        },
        body: JSON.stringify({
          providerId: "cloudflare",
          prompt: "a sunrise over mountains",
        }),
      });
      assert.equal(okImg.status, 200);
      assert.equal(imageCalls, 1);
      status = await quotaService.getStatus("u-phase4a", "user");
      assert.equal(status.dailyUsed, 2);

      // 7. Third request returns 429 on BOTH /api/gemini/chat/stream (JSON before SSE!) and /api/gemini/tts
      const overStream = await fetch(`${server.baseUrl}/api/gemini/chat/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      });
      assert.equal(overStream.status, 429);
      assert.match(overStream.headers.get("content-type") || "", /application\/json/);

      const overTts = await fetch(`${server.baseUrl}/api/gemini/tts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
        },
        body: JSON.stringify({ text: "hello" }),
      });
      assert.equal(overTts.status, 429);

      // 8. Maintenance mode blocks non-admin on /api/gemini and /api/image (503) while allowing admin
      const maintRes = configStore.applyAdminPatch(
        {
          maintenance: { enabled: true, message: "Scheduled maintenance." },
        },
        OFFICIAL_OWNER_UID
      );
      assert.equal(maintRes.ok, true);
      const userMaint = await fetch(`${server.baseUrl}/api/image/generate`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer user-token",
        },
        body: JSON.stringify({ prompt: "test" }),
      });
      assert.equal(userMaint.status, 503);

      const adminMaint = await fetch(`${server.baseUrl}/api/gemini/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer admin-token",
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "admin check" }] }),
      });
      assert.equal(adminMaint.status, 200);
    } finally {
      restoreAuth();
      await server.close();
    }
  });
});

describe("Phase 4B — Upload fail-closed production security", () => {
  it("refuses missing or weak UPLOAD_SIGNING_SECRET and silent local_sandbox in production", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-upl-p4b-"));
    try {
      const uploadSvc = new SecureUploadService({ rootDir: tmpRoot });

      // Explicit development allows ephemeral fallback
      process.env.NODE_ENV = "development";
      delete process.env.UPLOAD_SIGNING_SECRET;
      delete process.env.UPLOAD_STORAGE_BACKEND;
      delete process.env.ALLOW_LOCAL_SANDBOX_UPLOADS;
      assert.equal(getConfiguredUploadBinaryBackendMode(), "local_sandbox");
      assert.doesNotThrow(() => uploadSvc.assertSigningSecretConfigured());

      // Production rejects missing/short UPLOAD_SIGNING_SECRET
      process.env.NODE_ENV = "production";
      delete process.env.UPLOAD_SIGNING_SECRET;
      assert.throws(() => uploadSvc.assertSigningSecretConfigured(), /UPLOAD_SIGNING_SECRET/);
      assert.throws(() => uploadSvc.createSignedDownloadUrl("upl_1", "u1"), /UPLOAD_SIGNING_SECRET/);

      process.env.UPLOAD_SIGNING_SECRET = "too-short-secret";
      assert.throws(() => uploadSvc.assertSigningSecretConfigured(), /UPLOAD_SIGNING_SECRET/);

      process.env.UPLOAD_SIGNING_SECRET = crypto.randomBytes(24).toString("hex");
      assert.doesNotThrow(() => uploadSvc.assertSigningSecretConfigured());

      // Production refuses implicit or un-opted local_sandbox binary storage
      delete process.env.UPLOAD_STORAGE_BACKEND;
      assert.throws(() => getConfiguredUploadBinaryBackendMode(), /UPLOAD_STORAGE_BACKEND/);
      process.env.UPLOAD_STORAGE_BACKEND = "local_sandbox";
      assert.throws(() => getConfiguredUploadBinaryBackendMode(), /UPLOAD_STORAGE_BACKEND/);

      // Explicit firebase_storage or explicit ALLOW_LOCAL_SANDBOX_UPLOADS=true succeeds
      process.env.UPLOAD_STORAGE_BACKEND = "firebase_storage";
      assert.equal(getConfiguredUploadBinaryBackendMode(), "firebase_storage");
      process.env.UPLOAD_STORAGE_BACKEND = "local_sandbox";
      process.env.ALLOW_LOCAL_SANDBOX_UPLOADS = "true";
      assert.equal(getConfiguredUploadBinaryBackendMode(), "local_sandbox");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("enforces owner isolation on upload metadata, signed download, and delete", () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "jarvis-upl-own-"));
    try {
      process.env.NODE_ENV = "production";
      process.env.UPLOAD_SIGNING_SECRET = crypto.randomBytes(24).toString("hex");
      const uploadSvc = new SecureUploadService({ rootDir: tmpRoot });

      const stored = uploadSvc.storeUpload({
        ownerUid: "owner-a",
        fileName: "note.txt",
        claimedMimeType: "text/plain",
        content: Buffer.from("secret user text", "utf8"),
      });
      assert.equal(stored.ok, true);
      if (!stored.ok) return;

      assert.equal(uploadSvc.getMetadataForOwner(stored.metadata.fileId, "owner-b"), null);
      assert.equal(uploadSvc.deleteUpload(stored.metadata.fileId, "owner-b"), false);

      const url = new URL(stored.downloadUrl, "https://example.com");
      const exp = Number(url.searchParams.get("exp"));
      const sig = url.searchParams.get("sig") || "";

      // Tampering uid with owner-a's signature fails closed
      const spoofDownload = uploadSvc.verifySignedDownload({
        fileId: stored.metadata.fileId,
        uid: "owner-b",
        exp,
        sig,
      });
      assert.equal(spoofDownload.ok, false);
      assert.equal(spoofDownload.ok ? 200 : spoofDownload.statusCode, 403);
      assert.equal(uploadSvc.deleteUpload(stored.metadata.fileId, "owner-a"), true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("Phase 4C — Atomic reward session creation and concurrency safety", () => {
  it("keeps ads disabled by default and strictly caps concurrent issueSessionAsync calls in Firestore mode", async () => {
    const fakeDb = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(fakeDb, {
      binaryBackend: "local_sandbox",
    });
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    const quotaService = new ServerQuotaService(configStore, repos.quota);
    const secret = "phase4c-reward-secret-key-at-least-32-chars!!";
    const rewardService = new RewardedAdService({
      configStore,
      quotaService,
      rewardRepo: repos.rewards,
      signingSecretProvider: () => secret,
    });

    // Disabled by default
    assert.equal(configStore.getConfig().ads.enabled, false);
    assert.equal(configStore.getConfig().ads.providerMode, "disabled");
    const disabledRes = await rewardService.issueSessionAsync("u-reward-p4c");
    assert.equal(disabledRes.ok, false);
    assert.equal(disabledRes.ok ? 200 : disabledRes.statusCode, 503);

    // Enable HMAC SSV for concurrency verification
    const cfg = configStore.getConfig();
    const adPatch = configStore.applyAdminPatch(
      {
        featureFlags: { ...cfg.featureFlags, rewardedAdsEnabled: true },
        ads: {
          ...cfg.ads,
          enabled: true,
          providerMode: "ssv_hmac",
          maxRewardsPerDay: 2,
          cooldownSeconds: 60,
          sessionTtlSeconds: 300,
          rewardRequestsPerCompletion: 5,
        },
      },
      OFFICIAL_OWNER_UID
    );
    assert.equal(adPatch.ok, true);

    const baseNow = Date.now();
    // Fire 8 concurrent session creation requests -> strictly at most 3 may succeed!
    const concurrent = await Promise.all(
      Array.from({ length: 8 }, () => rewardService.issueSessionAsync("u-reward-p4c", baseNow))
    );
    const successes = concurrent.filter((r) => r.ok);
    const rejected = concurrent.filter((r) => !r.ok);
    assert.equal(successes.length, 3);
    assert.equal(rejected.length, 5);
    assert.ok(rejected.every((r) => !r.ok && r.statusCode === 429));

    // Claiming 1 verified session removes it from activeSessions, starts cooldown, and rejects replay.
    const first = successes[0];
    assert.ok(first.ok);
    const txId = `tx_p4c_${crypto.randomBytes(6).toString("hex")}`;
    const sig = crypto
      .createHmac("sha256", secret)
      .update(`${first.session.sessionId}:u-reward-p4c:${first.session.nonce}:${txId}`)
      .digest("hex");

    const granted = await rewardService.verifyAndGrantReward({
      uid: "u-reward-p4c",
      sessionId: first.session.sessionId,
      transactionId: txId,
      signature: sig,
      nowMs: baseNow + 1000,
    });
    assert.equal(granted.ok, true);
    assert.equal(granted.statusCode, 200);

    // Replay returns 409
    const replay = await rewardService.verifyAndGrantReward({
      uid: "u-reward-p4c",
      sessionId: first.session.sessionId,
      transactionId: txId,
      signature: sig,
      nowMs: baseNow + 2000,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.statusCode, 409);

    // Cooldown enforced atomically on subsequent session issuance
    const duringCooldown = await rewardService.issueSessionAsync("u-reward-p4c", baseNow + 5000);
    assert.equal(duringCooldown.ok, false);
    assert.equal(duringCooldown.ok ? 200 : duringCooldown.statusCode, 429);

    // After cooldown expires, new session succeeds (only 2 active remained)
    const afterCooldown = await rewardService.issueSessionAsync("u-reward-p4c", baseNow + 65_000);
    assert.equal(afterCooldown.ok, true);
  });
});

describe("Phase 4D — SSRF, DNS rebinding, and redirect blocking", () => {
  it("blocks private, loopback, metadata, CGNAT, benchmarking, and IPv4-mapped IPv6 targets", () => {
    const blockedIps = [
      "127.0.0.1",
      "0.0.0.0",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "198.18.0.1",
      "::",
      "::1",
      "fc00::1",
      "fd12::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:172.16.0.1",
    ];
    for (const ip of blockedIps) {
      assert.equal(isDisallowedIpAddress(ip), true, `Expected IP ${ip} to be blocked`);
    }
    assert.equal(isDisallowedIpAddress("8.8.8.8"), false);
    assert.equal(isDisallowedIpAddress("2606:4700:4700::1111"), false);

    const blockedUrls = [
      "http://api.groq.com/openai/v1/chat/completions",
      "https://user:pass@api.groq.com/v1",
      "https://localhost/api",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://127.0.0.1/admin",
      "https://169.254.169.254/latest/meta-data/",
      "https://[::ffff:172.16.0.1]/internal",
      "https://internal-service.internal/v1",
    ];
    for (const bad of blockedUrls) {
      assert.throws(() => assertSafeHttpsUrl(bad), `Expected URL ${bad} to be blocked`);
      assert.throws(() => assertSafeHttpsEndpoint(bad), `Expected CF URL ${bad} to be blocked`);
    }
  });

  it("blocks DNS rebinding to internal/metadata IPs and blocks HTTP 302 redirects", async () => {
    // DNS rebinding -> private IP
    setDnsLookupForTests(async () => [{ address: "169.254.169.254", family: 4 }]);
    await assert.rejects(
      () => assertSafeResolvedHostname(new URL("https://rebind.example.com/v1")),
      /blocked/i
    );

    // universalProxy passes redirect: "manual" and rejects 302 redirects
    setDnsLookupForTests(async () => [{ address: "93.184.216.34", family: 4 }]);
    let seenRedirectOption: RequestRedirect | undefined;
    setUniversalProxyFetchForTests(async (_input, init) => {
      seenRedirectOption = init?.redirect;
      return new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      });
    });
    await assert.rejects(
      () =>
        executeSafeUniversalProxy({
          url: "https://example.com/openai/v1/chat/completions",
          method: "POST",
          body: { messages: [] },
        }),
      /redirect/i
    );
    assert.equal(seenRedirectOption, "manual");

    // cloudflareImageEngine blocks redirects on both generation and connection test
    setCloudflareFetchForTests(async (_input, init) => {
      assert.equal(init?.redirect, "manual");
      return new Response(null, {
        status: 302,
        headers: { Location: "https://127.0.0.1/secret" },
      });
    });
    await assert.rejects(
      () =>
        executeCloudflareImageGeneration({
          prompt: "test",
          authMode: "custom_worker",
          customWorkerUrl: "https://worker.example.com",
        }),
      /redirect/i
    );
    const cfTest = await testCloudflareImageConnection({
      authMode: "custom_worker",
      customWorkerUrl: "https://worker.example.com",
    });
    assert.equal(cfTest.ok, false);
    assert.match(cfTest.message, /redirect/i);
  });
});

describe("Phase 4E — Cloudflare Worker authorization and CORS hygiene", () => {
  it("denies email-only ADMIN_EMAILS and requires verified non-anonymous Owner UID+email or explicit ADMIN_UIDS", () => {
    const cfg = resolveWorkerPlatformConfig({
      ADMIN_EMAILS: "spoofable-admin@example.com",
      ADMIN_UIDS: "explicit-admin-uid",
    });

    assert.equal(
      isAdminCaller(
        {
          uid: "someone-else",
          email: "spoofable-admin@example.com",
          emailVerified: true,
          isAnonymous: false,
          signInProvider: "google.com",
        },
        cfg
      ),
      false
    );
    assert.equal(
      isAdminCaller(
        {
          uid: OFFICIAL_OWNER_UID,
          email: "wrong-email@example.com",
          emailVerified: true,
          isAnonymous: false,
          signInProvider: "google.com",
        },
        cfg
      ),
      false
    );
    assert.equal(
      isAdminCaller(
        {
          uid: OFFICIAL_OWNER_UID,
          email: OFFICIAL_OWNER_EMAIL,
          emailVerified: true,
          isAnonymous: false,
          signInProvider: "google.com",
        },
        cfg
      ),
      true
    );
    assert.equal(
      isAdminCaller(
        {
          uid: "explicit-admin-uid",
          email: "ops@example.com",
          emailVerified: true,
          isAnonymous: false,
          signInProvider: "google.com",
        },
        cfg
      ),
      true
    );
    assert.equal(
      isAdminCaller(
        {
          uid: "explicit-admin-uid",
          email: "ops@example.com",
          emailVerified: false,
          isAnonymous: false,
          signInProvider: "password",
        },
        cfg
      ),
      false
    );
  });

  it("blocks obsolete AI Studio preview origins unless explicitly added via ALLOWED_CORS_ORIGINS", () => {
    const obsolete = "https://ais-dev-j7i5h5typgflodu3u7rth3-531603639687.asia-east1.run.app";
    const blocked = resolveCorsOrigin(
      new Request("https://jarvis.workers.dev/health", { headers: { Origin: obsolete } })
    );
    assert.equal(blocked.allowed, false);

    const allowlisted = resolveCorsOrigin(
      new Request("https://jarvis.workers.dev/health", { headers: { Origin: obsolete } }),
      obsolete
    );
    assert.equal(allowlisted.allowed, true);
  });
});
