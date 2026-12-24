import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import type { Request, Response } from "express";
import { CentralConfigStore, sharedCentralConfigStore } from "../server/config/configStore";
import { ServerQuotaService, sharedQuotaService } from "../server/quota/quotaService";
import { RewardedAdService } from "../server/ads/rewardService";
import { NotificationInfrastructureService } from "../server/notifications/notificationService";
import { FakeFirestoreClient } from "../server/storage/fakeFirestoreClient";
import { createFirestorePlatformRepositories } from "../server/storage/repositoryFactory";
import {
  createUniversalProviderRouter,
  setUniversalProxyFetchForTests,
} from "../server/providers/universalProxy";
import { sharedProviderCircuitBreaker } from "../server/reliability/providerReliability";
import type { AuthenticatedRequest } from "../server/auth/firebaseAdminAuth";
import type { FirestoreClientLike } from "../server/storage/repositories";

function createMockResponse() {
  let statusCode = 200;
  let jsonBody: unknown = undefined;
  let textBody = "";
  const headers = new Map<string, string>();
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    setHeader(name: string, val: string) {
      headers.set(name.toLowerCase(), val);
      return res;
    },
    type(val: string) {
      headers.set("content-type", val);
      return res;
    },
    json(payload: unknown) {
      jsonBody = payload;
      return res;
    },
    send(payload: unknown) {
      textBody = String(payload ?? "");
      return res;
    },
    write() {
      return true;
    },
    end() {
      return res;
    },
  };
  return {
    res: res as unknown as Response,
    getStatus: () => statusCode,
    getJson: () => jsonBody as Record<string, unknown>,
    getText: () => textBody,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
  };
}

function getProxyHandler(router: ReturnType<typeof createUniversalProviderRouter>) {
  const layer = (
    router as unknown as {
      stack: Array<{
        route?: { path?: string; stack?: Array<{ handle: (req: Request, res: Response) => Promise<void> }> };
      }>;
    }
  ).stack.find((l) => l.route?.path === "/proxy");
  assert.ok(layer?.route?.stack?.[0]?.handle, "Expected /proxy POST handler on router");
  return layer!.route!.stack![0].handle;
}

describe("Phase 1.1 — Provider Proxy Persistence Isolation", () => {
  it("uses injected Firestore-backed configStore and quotaService instead of in-memory singletons", async () => {
    sharedCentralConfigStore.applyAdminPatch(
      { maintenance: { enabled: false, message: "" } },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );
    sharedQuotaService.resetForTests();

    const db = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(db);
    const fsConfig = new CentralConfigStore(undefined, { configRepo: repos.config });
    const fsQuota = new ServerQuotaService(fsConfig, repos.quota);

    const router = createUniversalProviderRouter({
      configStore: fsConfig,
      quotaService: fsQuota,
    });
    const handler = getProxyHandler(router);

    const makeReq = (body: Record<string, unknown>) =>
      ({
        body,
        headers: {},
        readableEnded: true,
        complete: true,
        on: () => {},
        authUser: {
          uid: "uid_proxy_fs_test",
          email: "user@example.com",
          isAnonymous: false,
          emailVerified: true,
        },
      }) as unknown as AuthenticatedRequest;

    // 1. Maintenance mode enabled on Firestore config ONLY must block /proxy with 503.
    await fsConfig.applyAdminPatchAsync(
      { maintenance: { enabled: true, message: "DB maintenance window" } },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );
    const maintRes = createMockResponse();
    await handler(
      makeReq({
        url: "https://api.openai.com/v1/chat/completions",
        method: "POST",
        providerId: "openai",
        modelId: "gpt-4o-mini",
        body: { model: "gpt-4o-mini", messages: [{ role: "user", content: "hi" }] },
      }),
      maintRes.res
    );
    assert.equal(maintRes.getStatus(), 503);
    assert.equal(maintRes.getJson().maintenance, true);
    assert.equal(maintRes.getJson().error, "DB maintenance window");

    // 2. Disable maintenance; disable a specific model on Firestore config ONLY -> 403.
    setUniversalProxyFetchForTests(async () => {
      return new Response(
        JSON.stringify({ id: "cmpl_1", usage: { prompt_tokens: 10, completion_tokens: 15 } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
    try {
      await fsConfig.applyAdminPatchAsync(
        {
          maintenance: { enabled: false, message: "" },
          models: {
            availability: [
              { modelId: "blocked-model", providerId: "groq", enabled: false, minTier: "user" },
            ],
          },
        },
        "sm5n8s1P24Q33sosr2tLVR0fEVv2"
      );
      const modelRes = createMockResponse();
      await handler(
        makeReq({
          url: "https://api.groq.com/openai/v1/chat/completions",
          method: "POST",
          providerId: "groq",
          modelId: "blocked-model",
          body: { model: "blocked-model", messages: [{ role: "user", content: "hi" }] },
        }),
        modelRes.res
      );
      assert.equal(modelRes.getStatus(), 403);
      assert.equal(modelRes.getJson().errorType, "model");

      // 3. Upstream 200 commits quota in Firestore repo ONLY (in-memory singleton stays at 0).
      const okRes = createMockResponse();
      await handler(
        makeReq({
          url: "https://api.groq.com/openai/v1/chat/completions",
          method: "POST",
          providerId: "groq",
          modelId: "llama-3.3-70b-versatile",
          headers: { Authorization: "Bearer test-user-key" },
          body: { model: "llama-3.3-70b-versatile", messages: [{ role: "user", content: "hello" }] },
        }),
        okRes.res
      );
      assert.equal(okRes.getStatus(), 200);

      const fsStatus = await fsQuota.getStatus("uid_proxy_fs_test", "user");
      const memStatus = await sharedQuotaService.getStatus("uid_proxy_fs_test", "user");
      assert.equal(fsStatus.dailyUsed, 1);
      assert.equal(fsStatus.tokensUsedToday, 25);
      assert.equal(memStatus.dailyUsed, 0);

      // 4. Upstream 500 releases reservation without incrementing dailyUsed.
      setUniversalProxyFetchForTests(async () => {
        return new Response(JSON.stringify({ error: "upstream boom" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      });
      const errRes = createMockResponse();
      await handler(
        makeReq({
          url: "https://api.groq.com/openai/v1/chat/completions",
          method: "POST",
          providerId: "groq",
          modelId: "llama-3.3-70b-versatile",
          headers: { Authorization: "Bearer test-user-key" },
          body: { model: "llama-3.3-70b-versatile", messages: [{ role: "user", content: "retry" }] },
        }),
        errRes.res
      );
      assert.equal(errRes.getStatus(), 500);
      const fsStatusAfterErr = await fsQuota.getStatus("uid_proxy_fs_test", "user");
      assert.equal(fsStatusAfterErr.dailyUsed, 1);
      assert.equal(fsStatusAfterErr.activeReservations, 0);
    } finally {
      setUniversalProxyFetchForTests(null);
      sharedProviderCircuitBreaker.resetForTests();
      sharedQuotaService.resetForTests();
    }
  });
});

describe("Phase 1.2 — Atomic Reward Claim & Quota Credit", () => {
  it("commits reward lock and daily quota bonus inside ONE Firestore transaction and survives injected failure", async () => {
    const secret = "phase1_atomic_reward_secret_32bytes!";
    const innerDb = new FakeFirestoreClient();
    let txCalls = 0;
    let failNextTx = false;

    const trackedDb: FirestoreClientLike = {
      doc: (p) => innerDb.doc(p),
      collection: (p) => innerDb.collection(p),
      collectionGroup: (id) => innerDb.collectionGroup(id),
      async runTransaction(fn) {
        txCalls += 1;
        return innerDb.runTransaction(async (tx) => {
          const result = await fn(tx);
          if (failNextTx) {
            failNextTx = false;
            throw new Error("Simulated crash before transaction commit");
          }
          return result;
        });
      },
    };

    const repos = createFirestorePlatformRepositories(trackedDb);
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    await configStore.applyAdminPatchAsync(
      {
        featureFlags: { rewardedAdsEnabled: true },
        ads: {
          enabled: true,
          providerMode: "ssv_hmac",
          rewardRequestsPerCompletion: 7,
          maxRewardsPerDay: 2,
          cooldownSeconds: 0,
        },
      },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );

    const quota = new ServerQuotaService(configStore, repos.quota);
    const rewards = new RewardedAdService({
      configStore,
      quotaService: quota,
      rewardRepo: repos.rewards,
      signingSecretProvider: () => secret,
    });

    const nowMs = Date.UTC(2026, 5, 12, 10, 0, 0);
    const issued = await rewards.issueSessionAsync("uid_atomic", nowMs);
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    const txId = "tx_atomic_single_001";
    const sig = crypto
      .createHmac("sha256", secret)
      .update(`${issued.session.sessionId}:uid_atomic:${issued.session.nonce}:${txId}`)
      .digest("hex");

    // 1. Simulated crash right before tx commit -> NOTHING is consumed or credited!
    failNextTx = true;
    await assert.rejects(
      () =>
        rewards.verifyAndGrantReward({
          uid: "uid_atomic",
          sessionId: issued.session.sessionId,
          transactionId: txId,
          signature: sig,
          nowMs,
        }),
      /Simulated crash/
    );
    assert.equal((await quota.getStatus("uid_atomic", "user", nowMs)).dailyRewardBonus, 0);
    assert.equal(await repos.rewards.hasTransaction(txId), false);
    assert.equal((await repos.rewards.getSession("uid_atomic", issued.session.sessionId))?.status, "issued");

    // 2. Retry succeeds in EXACTLY ONE Firestore transaction (reward + quota together).
    const beforeTx = txCalls;
    const granted = await rewards.verifyAndGrantReward({
      uid: "uid_atomic",
      sessionId: issued.session.sessionId,
      transactionId: txId,
      signature: sig,
      nowMs,
    });
    assert.equal(txCalls - beforeTx, 1);
    assert.equal(granted.ok, true);
    assert.equal(granted.bonusBalanceToday, 7);
    assert.equal((await quota.getStatus("uid_atomic", "user", nowMs)).dailyRewardBonus, 7);

    // 3. Replay attempt is rejected with 409 and does NOT double-credit.
    const replay = await rewards.verifyAndGrantReward({
      uid: "uid_atomic",
      sessionId: issued.session.sessionId,
      transactionId: txId,
      signature: sig,
      nowMs,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.statusCode, 409);
    assert.equal((await quota.getStatus("uid_atomic", "user", nowMs)).dailyRewardBonus, 7);
  });

  it("rolls back memory-mode reward reservation if quota credit throws so retry succeeds", async () => {
    const secret = "phase1_mem_rollback_secret_32bytes!!";
    const configStore = new CentralConfigStore();
    configStore.applyAdminPatch(
      {
        featureFlags: { rewardedAdsEnabled: true },
        ads: {
          enabled: true,
          providerMode: "ssv_hmac",
          rewardRequestsPerCompletion: 5,
          maxRewardsPerDay: 2,
          cooldownSeconds: 0,
        },
      },
      "sm5n8s1P24Q33sosr2tLVR0fEVv2"
    );

    const quota = new ServerQuotaService(configStore);
    const origGrant = quota.grantRewardBonusRequests.bind(quota);
    let failOnce = true;
    quota.grantRewardBonusRequests = async (...args) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("Transient credit failure");
      }
      return origGrant(...args);
    };

    const rewards = new RewardedAdService({
      configStore,
      quotaService: quota,
      signingSecretProvider: () => secret,
    });
    const nowMs = Date.UTC(2026, 5, 12, 11, 0, 0);
    const issued = rewards.issueSession("uid_mem_rb", nowMs);
    assert.equal(issued.ok, true);
    if (!issued.ok) return;

    const txId = "tx_mem_rollback_001";
    const sig = crypto
      .createHmac("sha256", secret)
      .update(`${issued.session.sessionId}:uid_mem_rb:${issued.session.nonce}:${txId}`)
      .digest("hex");

    const failed = await rewards.verifyAndGrantReward({
      uid: "uid_mem_rb",
      sessionId: issued.session.sessionId,
      transactionId: txId,
      signature: sig,
      nowMs,
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.statusCode, 500);
    assert.equal(rewards.getHistory("uid_mem_rb", 10).length, 0);
    assert.equal((await quota.getStatus("uid_mem_rb", "user", nowMs)).dailyRewardBonus, 0);

    // Retry succeeds cleanly!
    const retried = await rewards.verifyAndGrantReward({
      uid: "uid_mem_rb",
      sessionId: issued.session.sessionId,
      transactionId: txId,
      signature: sig,
      nowMs,
    });
    assert.equal(retried.ok, true);
    assert.equal(retried.bonusBalanceToday, 5);
  });
});

describe("Phase 1.4 — Truthful FCM Availability Reporting", () => {
  it("reports fcmAvailable=false even when FCM env vars or stale Firestore config claim true", async () => {
    const prevProj = process.env.FCM_PROJECT_ID;
    const prevJson = process.env.FCM_SERVICE_ACCOUNT_JSON;
    try {
      process.env.FCM_PROJECT_ID = "demo-proj";
      process.env.FCM_SERVICE_ACCOUNT_JSON = "{}";

      const db = new FakeFirestoreClient();
      const repos = createFirestorePlatformRepositories(db);
      const envStore = new CentralConfigStore(undefined, { configRepo: repos.config });
      assert.equal(envStore.getPublicPayload().notifications.fcmAvailable, false);

      // Simulate stale persisted Firestore config doc with fcmConfigured: true
      const stale = envStore.getConfig();
      stale.notifications.fcmConfigured = true;
      await repos.config.save(stale);

      const hydratedStore = new CentralConfigStore(undefined, { configRepo: repos.config });
      await hydratedStore.hydrateFromRepository();
      const notifications = new NotificationInfrastructureService({
        configStore: hydratedStore,
        notificationRepo: repos.notifications,
      });
      hydratedStore.setFcmDispatchAvailable(notifications.isFcmConfigured);

      assert.equal(hydratedStore.getPublicPayload().notifications.fcmAvailable, false);

      // Dispatch must report queued_unconfigured and 0 delivered.
      await notifications.registerDeviceTokenAsync({
        uid: "uid_fcm_check",
        deviceId: "dev_1",
        token: "fake_push_token_0123456789abcdef",
        platform: "android",
      });
      const dispatchRes = await notifications.dispatch({
        target: { mode: "user", uid: "uid_fcm_check" },
        category: "announcements",
        title: "Notice",
        body: "Test body",
      });
      assert.equal(dispatchRes.ok, true);
      assert.equal(dispatchRes.fcmConfigured, false);
      assert.equal(dispatchRes.deliveredUsers, 0);
      assert.equal(dispatchRes.queuedUnconfiguredUsers, 1);

      const history = await notifications.getHistoryAsync("uid_fcm_check", 5);
      assert.equal(history[0]?.deliveryStatus, "queued_unconfigured");
    } finally {
      if (prevProj === undefined) delete process.env.FCM_PROJECT_ID;
      else process.env.FCM_PROJECT_ID = prevProj;
      if (prevJson === undefined) delete process.env.FCM_SERVICE_ACCOUNT_JSON;
      else process.env.FCM_SERVICE_ACCOUNT_JSON = prevJson;
    }
  });
});

describe("Phase 1.3 — Compiled Production Server Startup", () => {
  it("starts compiled server.js in production mode, serves core endpoints, and fails closed without STORAGE_BACKEND", async () => {
    const serverJsPath = path.resolve(process.cwd(), "server.js");
    assert.equal(
      fs.existsSync(serverJsPath),
      true,
      "Expected compiled server.js to exist (run `npm run build:server` first)."
    );

    // 1. Fail-closed check: NODE_ENV=production without STORAGE_BACKEND must exit non-zero.
    const failExitCode = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [serverJsPath], {
        env: {
          ...process.env,
          NODE_ENV: "production",
          STORAGE_BACKEND: "",
          ALLOW_IN_MEMORY_STORAGE: "false",
          PORT: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve(-1);
      }, 5000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.notEqual(failExitCode, 0);
    assert.notEqual(failExitCode, -1);

    // 2. Valid production startup with explicit single-node opt-in flag & strong signing secret serves HTTP 200.
    const port = 34567;
    const child = spawn(process.execPath, [serverJsPath], {
      env: {
        ...process.env,
        NODE_ENV: "production",
        STORAGE_BACKEND: "memory",
        ALLOW_IN_MEMORY_STORAGE: "true",
        UPLOAD_SIGNING_SECRET: "0123456789abcdef0123456789abcdef0123456789abcdef",
        PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    try {
      let ready = false;
      for (let i = 0; i < 40; i++) {
        try {
          const r = await fetch(`http://127.0.0.1:${port}/api/health`);
          if (r.ok) {
            ready = true;
            break;
          }
        } catch {
          // retry
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.equal(ready, true, "Compiled server.js did not become ready on /api/health");

      const cfgRes = await fetch(`http://127.0.0.1:${port}/api/platform/config`);
      assert.equal(cfgRes.status, 200);
      const cfgBody = (await cfgRes.json()) as {
        notifications: { fcmAvailable: boolean };
        ads: { enabled: boolean; providerMode: string };
      };
      assert.equal(cfgBody.notifications.fcmAvailable, false);
      assert.equal(cfgBody.ads.enabled, false);
      assert.equal(cfgBody.ads.providerMode, "disabled");
    } finally {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2000);
        child.on("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  });
});
