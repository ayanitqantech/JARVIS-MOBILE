import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getConfiguredStorageBackendMode,
  getConfiguredUploadBinaryBackendMode,
  resolveFirebaseAdminConfig,
} from "../server/storage/firebaseAdmin";
import { CentralConfigStore } from "../server/config/configStore";
import { SecureUploadService } from "../server/uploads/uploadService";
import { FakeFirestoreClient } from "../server/storage/fakeFirestoreClient";
import { InMemoryBinaryStore } from "../server/storage/binaryStores";
import { createFirestorePlatformRepositories } from "../server/storage/repositoryFactory";
import { handleWorkerRequest } from "../workers/jarvis-managed-ai/src/index";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);

function withEnv(overrides: Record<string, string | undefined>, fn: () => void): void {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe("Phase 3 — Production Fail-Closed Storage & Database ID Config", () => {
  it("refuses silent memory fallback in production unless explicitly allowed", () => {
    withEnv(
      { NODE_ENV: "production", STORAGE_BACKEND: undefined, ALLOW_IN_MEMORY_STORAGE: undefined },
      () => {
        assert.throws(() => getConfiguredStorageBackendMode(), /STORAGE_BACKEND/);
      }
    );

    withEnv(
      { NODE_ENV: "production", STORAGE_BACKEND: "memory", ALLOW_IN_MEMORY_STORAGE: undefined },
      () => {
        assert.throws(() => getConfiguredStorageBackendMode(), /STORAGE_BACKEND=memory/);
      }
    );

    withEnv(
      { NODE_ENV: "production", STORAGE_BACKEND: "memory", ALLOW_IN_MEMORY_STORAGE: "true" },
      () => {
        assert.equal(getConfiguredStorageBackendMode(), "memory");
      }
    );

    withEnv(
      { NODE_ENV: "production", STORAGE_BACKEND: "firestore", ALLOW_IN_MEMORY_STORAGE: undefined },
      () => {
        assert.equal(getConfiguredStorageBackendMode(), "firestore");
      }
    );

    withEnv({ NODE_ENV: "test", STORAGE_BACKEND: "redis_typo" }, () => {
      assert.throws(() => getConfiguredStorageBackendMode(), /Invalid STORAGE_BACKEND/);
    });

    withEnv({ UPLOAD_STORAGE_BACKEND: "firebase-storage" }, () => {
      assert.throws(() => getConfiguredUploadBinaryBackendMode(), /Invalid UPLOAD_STORAGE_BACKEND/);
    });
  });

  it("resolves custom Firestore database ID from env or firebase-applet-config.json", () => {
    withEnv(
      {
        FIREBASE_PROJECT_ID: "gen-lang-client-0699154599",
        FIRESTORE_DATABASE_ID: "custom-db-phase3",
      },
      () => {
        const cfg = resolveFirebaseAdminConfig();
        assert.equal(cfg.projectId, "gen-lang-client-0699154599");
        assert.equal(cfg.firestoreDatabaseId, "custom-db-phase3");
      }
    );
  });
});

describe("Phase 3 — Zero-Cost Upload Cleanup Strategy", () => {
  it("reclaims expired uploads lazily per owner and via collectionGroup without paid schedulers", async () => {
    const db = new FakeFirestoreClient();
    const repos = createFirestorePlatformRepositories(db);
    const binaryStore = new InMemoryBinaryStore();
    const configStore = new CentralConfigStore(undefined, { configRepo: repos.config });
    const uploads = new SecureUploadService({
      configStore,
      uploadRepo: repos.uploads,
      binaryStore,
      signingSecretProvider: () => "phase3_upload_secret",
    });

    const nowMs = Date.UTC(2026, 5, 10, 12, 0, 0);
    // Expired upload for Alice
    const expiredAlice = await uploads.storeUploadAsync({
      ownerUid: "uid_alice",
      fileName: "old_alice.png",
      claimedMimeType: "image/png",
      content: VALID_PNG,
      kind: "temp_upload",
      nowMs: nowMs - 48 * 3600_000,
    });
    // Fresh upload for Alice
    const freshAlice = await uploads.storeUploadAsync({
      ownerUid: "uid_alice",
      fileName: "fresh_alice.png",
      claimedMimeType: "image/png",
      content: VALID_PNG,
      kind: "temp_upload",
      nowMs,
    });
    // Expired upload for Bob
    const expiredBob = await uploads.storeUploadAsync({
      ownerUid: "uid_bob",
      fileName: "old_bob.png",
      claimedMimeType: "image/png",
      content: VALID_PNG,
      kind: "temp_upload",
      nowMs: nowMs - 48 * 3600_000,
    });

    assert.ok(expiredAlice.ok && freshAlice.ok && expiredBob.ok);

    // Listing Alice's uploads lazily sweeps Alice's expired file (leaving Bob's untouched)
    const aliceList = await uploads.listUserUploadsAsync("uid_alice", nowMs);
    assert.equal(aliceList.length, 1);
    assert.equal(aliceList[0].fileId, freshAlice.metadata.fileId);

    const aliceExpiredCheck = await binaryStore.getObject({
      ownerUid: "uid_alice",
      fileId: expiredAlice.metadata.fileId,
      ext: ".png",
      expectedSizeBytes: VALID_PNG.length,
    });
    assert.equal(aliceExpiredCheck.ok, false);

    // Cross-user collectionGroup cleanup sweeps Bob's expired file cleanly
    const sweptCount = await uploads.cleanupExpiredUploadsAsync(nowMs);
    assert.equal(sweptCount, 1);

    const bobExpiredCheck = await binaryStore.getObject({
      ownerUid: "uid_bob",
      fileId: expiredBob.metadata.fileId,
      ext: ".png",
      expectedSizeBytes: VALID_PNG.length,
    });
    assert.equal(bobExpiredCheck.ok, false);
  });
});

describe("Phase 3 — Worker Durable Object Failure Handling", () => {
  it("returns 503 instead of misleading 429 when QUOTA_LEDGER_DO rate-check throws", async () => {
    const mockPublicKeys = {
      "kid-test": "",
    };
    assert.ok(mockPublicKeys);
    // Create a minimal RS256-signed Firebase JWT dynamically for local verification
    const crypto = await import("node:crypto");
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    const b64u = (input: string | Buffer) =>
      Buffer.from(input).toString("base64url");
    const nowSec = Math.floor(Date.now() / 1000);
    const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "kid-p3" }));
    const payload = b64u(
      JSON.stringify({
        iss: "https://securetoken.google.com/gen-lang-client-0699154599",
        aud: "gen-lang-client-0699154599",
        sub: "uid_phase3",
        user_id: "uid_phase3",
        iat: nowSec - 10,
        exp: nowSec + 3600,
        email: "user@example.com",
        email_verified: true,
        firebase: { sign_in_provider: "google.com" },
      })
    );
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    const sig = signer.sign(privateKey).toString("base64url");
    const token = `${header}.${payload}.${sig}`;

    const brokenDoNamespace = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: async () => {
          throw new Error("Durable Object transient failure");
        },
      }),
    };

    const req = new Request("https://jarvis-managed-ai.example/models", {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });

    const mockFetcher: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("jwk")) {
        return Response.json({ keys: [{ ...jwk, kid: "kid-p3", alg: "RS256", use: "sig" }] });
      }
      return Response.json({ data: [] });
    };

    const res = await handleWorkerRequest(
      req,
      {
        GROQ_API_KEY: "test_only_non_real",
        FIREBASE_PROJECT_ID: "gen-lang-client-0699154599",
        QUOTA_LEDGER_DO: brokenDoNamespace,
      },
      mockFetcher
    );
    assert.equal(res.status, 503);
  });
});
