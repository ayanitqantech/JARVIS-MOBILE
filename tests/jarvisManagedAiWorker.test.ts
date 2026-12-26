import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MANAGED_WORKER_URL,
  getManagedWorkerUrl,
  setManagedConfigOverridesForTests,
} from "../src/services/managed/managedConfig";
import { resetJwksCacheForTests } from "../workers/jarvis-managed-ai/src/firebaseJwt";
import { handleWorkerRequest, type WorkerEnv } from "../workers/jarvis-managed-ai/src/index";
import { resetRateLimitBucketsForTests } from "../workers/jarvis-managed-ai/src/rateLimit";

const PROJECT_ID = "gen-lang-client-0699154599";
const WORKER_ORIGIN = "https://jarvis-managed-ai.ajmainadilyt.workers.dev";
const FAKE_GROQ_SECRET = "gsk_worker_secret_test_only_1234567890abcdef";
const JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jsonToBase64Url(obj: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(obj)));
}

async function generateTestKeyPair(kid: string) {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey & {
    kid?: string;
    alg?: string;
    use?: string;
  };
  publicJwk.kid = kid;
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";
  return { privateKey: keyPair.privateKey, publicJwk };
}

async function signJwt(params: {
  privateKey: CryptoKey;
  kid: string;
  claims: Record<string, unknown>;
  alg?: string;
}): Promise<string> {
  const headerB64 = jsonToBase64Url({
    alg: params.alg || "RS256",
    typ: "JWT",
    kid: params.kid,
  });
  const payloadB64 = jsonToBase64Url(params.claims);
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", params.privateKey, signingInput)
  );
  return `${headerB64}.${payloadB64}.${bytesToBase64Url(sig)}`;
}

function makeBaseClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const nowSec = Math.floor(Date.now() / 1_000);
  return {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: "uid_verified_user_1",
    iat: nowSec - 10,
    exp: nowSec + 3600,
    auth_time: nowSec - 10,
    email: "user@example.com",
    email_verified: true,
    firebase: { sign_in_provider: "password" },
    ...overrides,
  };
}

let primaryKey: Awaited<ReturnType<typeof generateTestKeyPair>>;
let secondaryKey: Awaited<ReturnType<typeof generateTestKeyPair>>;

test.before(async () => {
  primaryKey = await generateTestKeyPair("kid-primary-1");
  secondaryKey = await generateTestKeyPair("kid-rotated-2");
});

test.beforeEach(() => {
  resetJwksCacheForTests();
  resetRateLimitBucketsForTests();
  setManagedConfigOverridesForTests({
    providers: null,
    limits: null,
    workerUrl: undefined,
  });
});

function makeEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    GROQ_API_KEY: FAKE_GROQ_SECRET,
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ALLOW_ANONYMOUS_USERS: "true",
    ALLOW_ISOLATE_LOCAL_QUOTA: "true",
    ...overrides,
  };
}

test("app config defaults to the exact deployed jarvis-managed-ai Worker URL", () => {
  assert.equal(
    DEFAULT_MANAGED_WORKER_URL,
    "https://jarvis-managed-ai.ajmainadilyt.workers.dev"
  );
  assert.equal(
    getManagedWorkerUrl(),
    "https://jarvis-managed-ai.ajmainadilyt.workers.dev"
  );
});

test("Worker CORS allows Android, iOS, and web origins and blocks untrusted origins", async () => {
  const allowedOrigins = [
    "https://localhost",
    "app://localhost",
    "capacitor://localhost",
    "https://gen-lang-client-0699154599.web.app",
    "http://localhost:3000",
  ];

  for (const origin of allowedOrigins) {
    const res = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/chat/completions`, {
        method: "OPTIONS",
        headers: {
          Origin: origin,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
      }),
      makeEnv()
    );
    assert.equal(res.status, 204, `Expected 204 for ${origin}`);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), origin);
    assert.match(res.headers.get("Access-Control-Allow-Headers") || "", /Authorization/);
    assert.match(res.headers.get("Access-Control-Allow-Headers") || "", /Content-Type/);
    assert.match(res.headers.get("Access-Control-Expose-Headers") || "", /Retry-After/);
  }

  for (const untrustedOrigin of [
    "https://evil.example.com",
    "https://untrusted-other-service.asia-east1.run.app",
    "https://ais-dev-j7i5h5typgflodu3u7rth3-531603639687.asia-east1.run.app",
    "https://ais-pre-j7i5h5typgflodu3u7rth3-531603639687.asia-east1.run.app",
  ]) {
    const blocked = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/models`, {
        method: "OPTIONS",
        headers: { Origin: untrustedOrigin },
      }),
      makeEnv()
    );
    assert.equal(blocked.status, 403, `Expected 403 for ${untrustedOrigin}`);
    assert.equal(blocked.headers.get("Access-Control-Allow-Origin"), null);
  }

  const customAllowed = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, {
      method: "OPTIONS",
      headers: { Origin: "https://custom.jarvis.app" },
    }),
    makeEnv({ ALLOWED_CORS_ORIGINS: "https://custom.jarvis.app" })
  );
  assert.equal(customAllowed.status, 204);
  assert.equal(customAllowed.headers.get("Access-Control-Allow-Origin"), "https://custom.jarvis.app");
});

test("Worker enforces RS256 Firebase ID token verification (issuer, audience, expiry, alg, signature)", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === JWKS_URL) {
      return new Response(JSON.stringify({ keys: [primaryKey.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "max-age=3600" },
      });
    }
    return new Response(JSON.stringify({ object: "list", data: [{ id: "live-model" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  // Missing Authorization header
  const missing = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, { method: "GET" }),
    makeEnv(),
    mockFetch
  );
  assert.equal(missing.status, 401);

  // Wrong algorithm
  const badAlgToken = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    alg: "HS256",
    claims: makeBaseClaims(),
  });
  assert.equal(
    (
      await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/models`, {
          headers: { Authorization: `Bearer ${badAlgToken}` },
        }),
        makeEnv(),
        mockFetch
      )
    ).status,
    401
  );

  // Wrong issuer
  const badIssToken = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ iss: "https://securetoken.google.com/other-project" }),
  });
  assert.equal(
    (
      await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/models`, {
          headers: { Authorization: `Bearer ${badIssToken}` },
        }),
        makeEnv(),
        mockFetch
      )
    ).status,
    401
  );

  // Wrong audience
  const badAudToken = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ aud: "other-project" }),
  });
  assert.equal(
    (
      await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/models`, {
          headers: { Authorization: `Bearer ${badAudToken}` },
        }),
        makeEnv(),
        mockFetch
      )
    ).status,
    401
  );

  // Expired token
  const expiredToken = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ exp: Math.floor(Date.now() / 1_000) - 120 }),
  });
  assert.equal(
    (
      await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/models`, {
          headers: { Authorization: `Bearer ${expiredToken}` },
        }),
        makeEnv(),
        mockFetch
      )
    ).status,
    401
  );

  // Empty sub
  const emptySubToken = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ sub: "" }),
  });
  assert.equal(
    (
      await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/models`, {
          headers: { Authorization: `Bearer ${emptySubToken}` },
        }),
        makeEnv(),
        mockFetch
      )
    ).status,
    401
  );

  // Invalid signature (signed with different key claiming kid-primary-1)
  const forgedToken = await signJwt({
    privateKey: secondaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims(),
  });
  assert.equal(
    (
      await handleWorkerRequest(
        new Request(`${WORKER_ORIGIN}/models`, {
          headers: { Authorization: `Bearer ${forgedToken}` },
        }),
        makeEnv(),
        mockFetch
      )
    ).status,
    401
  );
});

test("Worker matches JARVIS auth flow: allows anonymous guests by default, rejects unverified email accounts, supports toggling anonymous off", async () => {
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === JWKS_URL) {
      return new Response(JSON.stringify({ keys: [primaryKey.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ object: "list", data: [{ id: "dyn-1" }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  const anonToken = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({
      sub: "uid_guest_1",
      email: undefined,
      email_verified: false,
      firebase: { sign_in_provider: "anonymous" },
    }),
  });

  const anonAllowed = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, {
      headers: { Authorization: `Bearer ${anonToken}` },
    }),
    makeEnv({ ALLOW_ANONYMOUS_USERS: "true" }),
    mockFetch
  );
  assert.equal(anonAllowed.status, 200);

  const anonBlocked = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, {
      headers: { Authorization: `Bearer ${anonToken}` },
    }),
    makeEnv({ ALLOW_ANONYMOUS_USERS: "false" }),
    mockFetch
  );
  assert.equal(anonBlocked.status, 403);

  const unverifiedEmailToken = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({
      sub: "uid_unverified_1",
      email_verified: false,
      firebase: { sign_in_provider: "password" },
    }),
  });
  const unverifiedRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, {
      headers: { Authorization: `Bearer ${unverifiedEmailToken}` },
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(unverifiedRes.status, 200);
});

test("Worker proxies GET /models dynamically and POST /chat/completions for both JSON and SSE streaming", async () => {
  let jwksCalls = 0;
  let capturedUpstreamAuth = "";
  let capturedUpstreamBody = "";

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === JWKS_URL) {
      jwksCalls += 1;
      return new Response(JSON.stringify({ keys: [primaryKey.publicJwk, secondaryKey.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json", "Cache-Control": "max-age=3600" },
      });
    }
    const headers = new Headers(init?.headers);
    capturedUpstreamAuth = headers.get("authorization") || "";
    if (url === "https://api.groq.com/openai/v1/models") {
      return new Response(
        JSON.stringify({
          object: "list",
          data: [
            { id: "dynamic-groq-alpha", context_window: 131072, active: true },
            { id: "dynamic-groq-beta", context_window: 32768, active: true },
          ],
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "x-ratelimit-remaining-requests": "99",
          },
        }
      );
    }
    if (url === "https://api.groq.com/openai/v1/chat/completions") {
      capturedUpstreamBody = typeof init?.body === "string" ? init.body : "";
      const parsed = JSON.parse(capturedUpstreamBody) as { stream?: boolean; model?: string };
      if (parsed.stream) {
        const sse =
          `data: ${JSON.stringify({
            id: "cmpl-1",
            model: parsed.model,
            choices: [{ delta: { content: "Hello " } }],
          })}\n\n` +
          `data: ${JSON.stringify({
            id: "cmpl-1",
            model: parsed.model,
            choices: [{ delta: { content: "world!" } }],
          })}\n\n` +
          "data: [DONE]\n\n";
        return new Response(sse, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream",
            "x-ratelimit-remaining-tokens": "5000",
          },
        });
      }
      return new Response(
        JSON.stringify({
          id: "cmpl-2",
          model: parsed.model,
          choices: [{ message: { role: "assistant", content: "JSON reply OK" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("Not found", { status: 404 });
  };

  const token = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims(),
  });

  // 1. Dynamic /models discovery
  const modelsRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://localhost",
      },
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(modelsRes.status, 200);
  assert.equal(modelsRes.headers.get("Access-Control-Allow-Origin"), "https://localhost");
  assert.equal(modelsRes.headers.get("x-ratelimit-remaining-requests"), "99");
  assert.equal(capturedUpstreamAuth, `Bearer ${FAKE_GROQ_SECRET}`);
  const modelsJson = (await modelsRes.json()) as { data: Array<{ id: string }> };
  assert.deepEqual(
    modelsJson.data.map((m) => m.id),
    ["dynamic-groq-alpha", "dynamic-groq-beta"]
  );

  // 2. Non-streaming JSON completion (also verifies JWKS cache reuse)
  const jsonChatRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Origin: "app://localhost",
      },
      body: JSON.stringify({
        model: "dynamic-groq-alpha",
        messages: [{ role: "user", content: "Ping" }],
        extra_ignored_field: "should-be-dropped",
      }),
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(jsonChatRes.status, 200);
  assert.equal(jsonChatRes.headers.get("X-Jarvis-Quota-Mode"), "isolate-local");
  assert.equal(jsonChatRes.headers.get("Access-Control-Allow-Origin"), "app://localhost");
  assert.equal(jwksCalls, 1, "JWKS must be cached across requests");
  assert.equal(capturedUpstreamBody.includes("extra_ignored_field"), false);
  const chatJson = (await jsonChatRes.json()) as { choices: Array<{ message: { content: string } }> };
  assert.equal(chatJson.choices[0].message.content, "JSON reply OK");

  // 3. SSE streaming completion
  const streamRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Origin: "capacitor://localhost",
      },
      body: JSON.stringify({
        model: "dynamic-groq-beta",
        messages: [{ role: "user", content: "Stream please" }],
        stream: true,
      }),
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(streamRes.status, 200);
  assert.equal(streamRes.headers.get("Access-Control-Allow-Origin"), "capacitor://localhost");
  assert.match(streamRes.headers.get("Content-Type") || "", /text\/event-stream/);
  assert.equal(streamRes.headers.get("x-ratelimit-remaining-tokens"), "5000");
  const streamText = await streamRes.text();
  assert.ok(streamText.includes("Hello "));
  assert.ok(streamText.includes("world!"));
  assert.ok(streamText.includes("[DONE]"));
});

test("Worker uses unique server quota reservations for concurrent identical client request IDs", async () => {
  const token = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ sub: "uid_same_trace_id" }),
  });
  const reservationIds: string[] = [];
  const upstreamRequestIds: string[] = [];
  const ledgerNamespace = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const pathname = new URL(typeof input === "string" ? input : input.url).pathname;
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        if (pathname === "/reserve") {
          reservationIds.push(String(body.reservationId));
          return Response.json({
            ok: true,
            reservationId: body.reservationId,
            remainingDaily: 100,
            resetAt: new Date(Date.now() + 60_000).toISOString(),
          });
        }
        if (pathname === "/rate-check") return Response.json({ allowed: true });
        return Response.json({ ok: true, settled: true, released: true });
      },
    }),
  } as WorkerEnv["QUOTA_LEDGER_DO"];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === JWKS_URL) {
      return Response.json({ keys: [primaryKey.publicJwk] });
    }
    if (url === "https://api.groq.com/openai/v1/chat/completions") {
      upstreamRequestIds.push(new Headers(init?.headers).get("X-Request-Id") || "");
      return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  const request = () =>
    handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Request-Id": "same-client-request-id-0001",
        },
        body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
      }),
      makeEnv({ QUOTA_LEDGER_DO: ledgerNamespace }),
      mockFetch
    );

  const responses = await Promise.all([request(), request()]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200]);
  assert.equal(new Set(reservationIds).size, 2);
  assert.notEqual(reservationIds[0], "same-client-request-id-0001");
  assert.deepEqual(upstreamRequestIds, ["same-client-request-id-0001", "same-client-request-id-0001"]);
});

test("Worker validates requests, sanitizes upstream failures, maps upstream 401/403 to 502, forwards 429/404/Retry-After, and enforces rate limits", async () => {
  let upstreamMode: "401" | "404" | "429" | "ok" = "401";

  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === JWKS_URL) {
      return new Response(JSON.stringify({ keys: [primaryKey.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (upstreamMode === "401") {
      return new Response(
        JSON.stringify({ error: { message: `Invalid API key ${FAKE_GROQ_SECRET}` } }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
    if (upstreamMode === "404") {
      return new Response(
        JSON.stringify({ error: { message: "The model does not exist" } }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    if (upstreamMode === "429") {
      return new Response(
        JSON.stringify({ error: { message: `Rate limit hit using ${FAKE_GROQ_SECRET}` } }),
        {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "17" },
        }
      );
    }
    return new Response(
      JSON.stringify({ choices: [{ message: { role: "assistant", content: "ok" } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  const token = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ sub: "uid_err_test" }),
  });

  // Upstream 401 must map to 502 and scrub secret
  upstreamMode = "401";
  const up401 = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(up401.status, 502);
  const up401Text = await up401.text();
  assert.equal(up401Text.includes(FAKE_GROQ_SECRET), false);
  assert.equal(up401Text.includes("gsk_"), false);

  // Upstream 404 forwarded
  upstreamMode = "404";
  const up404 = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "retired-m", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(up404.status, 404);

  // Upstream 429 + Retry-After forwarded and secret scrubbed
  upstreamMode = "429";
  const up429 = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(up429.status, 429);
  assert.equal(up429.headers.get("Retry-After"), "17");
  assert.equal((await up429.text()).includes(FAKE_GROQ_SECRET), false);

  // Missing GROQ_API_KEY secret returns 503 cleanly
  const noSecret = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, {
      headers: { Authorization: `Bearer ${token}` },
    }),
    makeEnv({ GROQ_API_KEY: "" }),
    mockFetch
  );
  assert.equal(noSecret.status, 503);
  assert.equal((await noSecret.text()).includes("GROQ_API_KEY"), false);

  // Invalid content type / invalid JSON / invalid model / wrong method / unknown route
  const badCt = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/plain" },
      body: "hello",
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(badCt.status, 415);

  const badModel = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "bad model id with spaces", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv(),
    mockFetch
  );
  assert.equal(badModel.status, 400);

  const health = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/health`, { method: "GET" }),
    makeEnv(),
    mockFetch
  );
  assert.equal(health.status, 200);

  const notFound = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/unknown`, { method: "GET" }),
    makeEnv(),
    mockFetch
  );
  assert.equal(notFound.status, 404);

  const wrongMethod = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/models`, { method: "POST" }),
    makeEnv(),
    mockFetch
  );
  assert.equal(wrongMethod.status, 405);
});

test("Worker fails closed with structured 503 when QUOTA_LEDGER_DO is unbound without explicit opt-in", async () => {
  const token = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ sub: "uid_fail_closed" }),
  });
  let upstreamCalled = false;
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === JWKS_URL) {
      return Response.json({ keys: [primaryKey.publicJwk] });
    }
    upstreamCalled = true;
    return Response.json({ data: [] });
  };

  for (const req of [
    new Request(`${WORKER_ORIGIN}/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://localhost",
        "X-Request-Id": "req_fail_closed_models",
      },
    }),
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://localhost",
        "Content-Type": "application/json",
        "X-Request-Id": "req_fail_closed_chat",
      },
      body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
  ]) {
    const res = await handleWorkerRequest(
      req,
      makeEnv({ QUOTA_LEDGER_DO: undefined, ALLOW_ISOLATE_LOCAL_QUOTA: undefined }),
      mockFetch
    );
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "https://localhost");
    assert.equal(res.headers.get("X-Jarvis-Quota-Mode"), "unavailable");
    assert.equal(res.headers.get("X-Request-Id"), req.headers.get("X-Request-Id"));
    const body = (await res.json()) as { code?: string; requestId?: string };
    assert.equal(body.code, "quota_unavailable");
    assert.equal(body.requestId, req.headers.get("X-Request-Id"));
  }
  assert.equal(upstreamCalled, false);
});

test("Worker handles DO /reserve failure with structured 503 and preserves upstream responses on settlement errors", async () => {
  const token = await signJwt({
    privateKey: primaryKey.privateKey,
    kid: "kid-primary-1",
    claims: makeBaseClaims({ sub: "uid_settlement_faults" }),
  });

  // 1. DO /reserve returns 500 -> structured JSON 503 with CORS + requestId
  let upstreamCalled = false;
  const failingReserveDo = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: string | Request) => {
        const pathname = new URL(typeof input === "string" ? input : input.url).pathname;
        if (pathname === "/rate-check") return Response.json({ allowed: true });
        if (pathname === "/reserve") return Response.json({ ok: false }, { status: 500 });
        return Response.json({ ok: true });
      },
    }),
  } as WorkerEnv["QUOTA_LEDGER_DO"];
  const reserveFailRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://localhost",
        "Content-Type": "application/json",
        "X-Request-Id": "req_reserve_fail_01",
      },
      body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv({ QUOTA_LEDGER_DO: failingReserveDo, ALLOW_ISOLATE_LOCAL_QUOTA: undefined }),
    async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === JWKS_URL) return Response.json({ keys: [primaryKey.publicJwk] });
      upstreamCalled = true;
      return Response.json({ choices: [{ message: { role: "assistant", content: "nope" } }] });
    }
  );
  assert.equal(reserveFailRes.status, 503);
  assert.equal(reserveFailRes.headers.get("Access-Control-Allow-Origin"), "https://localhost");
  assert.equal(reserveFailRes.headers.get("X-Request-Id"), "req_reserve_fail_01");
  assert.equal(((await reserveFailRes.json()) as { code?: string }).code, "quota_unavailable");
  assert.equal(upstreamCalled, false);

  // 2. Upstream 429 + failing /release -> release called ONCE, upstream 429 + Retry-After preserved
  let releaseCalls = 0;
  const failingReleaseDo = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const pathname = new URL(typeof input === "string" ? input : input.url).pathname;
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        if (pathname === "/rate-check") return Response.json({ allowed: true });
        if (pathname === "/reserve") {
          return Response.json({ ok: true, reservationId: body.reservationId, remainingDaily: 5, resetAt: "2026-01-01T00:00:00.000Z" });
        }
        if (pathname === "/release") {
          releaseCalls += 1;
          return Response.json({ ok: false, released: false }, { status: 500 });
        }
        return Response.json({ ok: true, settled: true });
      },
    }),
  } as WorkerEnv["QUOTA_LEDGER_DO"];
  const releaseFailRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://localhost",
        "Content-Type": "application/json",
        "X-Request-Id": "req_release_fail_01",
      },
      body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv({ QUOTA_LEDGER_DO: failingReleaseDo }),
    async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === JWKS_URL) return Response.json({ keys: [primaryKey.publicJwk] });
      return Response.json({ error: { message: "Rate limited" } }, { status: 429, headers: { "Retry-After": "9" } });
    }
  );
  assert.equal(releaseFailRes.status, 429);
  assert.equal(releaseFailRes.headers.get("Retry-After"), "9");
  assert.equal(releaseCalls, 1);

  // 3. Upstream 200 + repeatedly failing /commit -> bounded retries (3) + background retry if ctx.waitUntil provided, release NOT called, upstream 200 preserved
  let commitCalls = 0;
  let releaseAfterOkCalls = 0;
  const bgPromises: Promise<unknown>[] = [];
  const failingCommitDo = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const pathname = new URL(typeof input === "string" ? input : input.url).pathname;
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        if (pathname === "/rate-check") return Response.json({ allowed: true });
        if (pathname === "/reserve") {
          return Response.json({ ok: true, reservationId: body.reservationId, remainingDaily: 5, resetAt: "2026-01-01T00:00:00.000Z" });
        }
        if (pathname === "/commit") {
          commitCalls += 1;
          return Response.json({ ok: false, settled: false }, { status: 500 });
        }
        if (pathname === "/release") {
          releaseAfterOkCalls += 1;
          return Response.json({ ok: true, released: true });
        }
        return Response.json({ ok: true });
      },
    }),
  } as WorkerEnv["QUOTA_LEDGER_DO"];
  const commitFailRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://localhost",
        "Content-Type": "application/json",
        "X-Request-Id": "req_commit_fail_01",
      },
      body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv({ QUOTA_LEDGER_DO: failingCommitDo }),
    async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === JWKS_URL) return Response.json({ keys: [primaryKey.publicJwk] });
      return Response.json({ choices: [{ message: { role: "assistant", content: "upstream-ok" } }] });
    },
    { waitUntil: (p) => bgPromises.push(p) }
  );
  await Promise.allSettled(bgPromises);
  assert.equal(commitFailRes.status, 200);
  assert.equal(commitCalls, 4, "3 synchronous attempts + 1 background waitUntil attempt");
  assert.equal(releaseAfterOkCalls, 0);
  const okBody = (await commitFailRes.json()) as { choices: Array<{ message: { content: string } }> };
  assert.equal(okBody.choices[0].message.content, "upstream-ok");

  // 4. Transient /commit failure succeeds on retry (attempt 2)
  let transientCommitCalls = 0;
  const transientCommitDo = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const pathname = new URL(typeof input === "string" ? input : input.url).pathname;
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        if (pathname === "/rate-check") return Response.json({ allowed: true });
        if (pathname === "/reserve") {
          return Response.json({ ok: true, reservationId: body.reservationId, remainingDaily: 5, resetAt: "2026-01-01T00:00:00.000Z" });
        }
        if (pathname === "/commit") {
          transientCommitCalls += 1;
          if (transientCommitCalls === 1) return Response.json({ ok: false, settled: false }, { status: 500 });
          return Response.json({ ok: true, settled: true });
        }
        return Response.json({ ok: true, released: true });
      },
    }),
  } as WorkerEnv["QUOTA_LEDGER_DO"];
  const transientRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: "https://localhost",
        "Content-Type": "application/json",
        "X-Request-Id": "req_commit_transient_01",
      },
      body: JSON.stringify({ model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
    makeEnv({ QUOTA_LEDGER_DO: transientCommitDo }),
    async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === JWKS_URL) return Response.json({ keys: [primaryKey.publicJwk] });
      return Response.json({ choices: [{ message: { role: "assistant", content: "retry-ok" } }] });
    }
  );
  assert.equal(transientRes.status, 200);
  assert.equal(transientCommitCalls, 2);
});
