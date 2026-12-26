import assert from "node:assert/strict";
import test from "node:test";
import { resetJwksCacheForTests } from "../workers/jarvis-managed-ai/src/firebaseJwt";
import { handleWorkerRequest, type WorkerEnv } from "../workers/jarvis-managed-ai/src/index";
import { resetRateLimitBucketsForTests } from "../workers/jarvis-managed-ai/src/rateLimit";

const PROJECT_ID = "gen-lang-client-0699154599";
const WORKER_ORIGIN = "https://jarvis-managed-ai.example";
const JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

function b64u(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function jsonB64u(obj: unknown): string {
  return b64u(new TextEncoder().encode(JSON.stringify(obj)));
}

let testKey: { privateKey: CryptoKey; publicJwk: JsonWebKey & { kid?: string; alg?: string; use?: string } };

test.before(async () => {
  const kp = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"]
  );
  const pub = (await crypto.subtle.exportKey("jwk", kp.publicKey)) as JsonWebKey & {
    kid?: string;
    alg?: string;
    use?: string;
  };
  pub.kid = "kid-mp-1";
  pub.alg = "RS256";
  pub.use = "sig";
  testKey = { privateKey: kp.privateKey, publicJwk: pub };
});

test.beforeEach(() => {
  resetJwksCacheForTests();
  resetRateLimitBucketsForTests();
});

async function makeToken(sub = "uid_mp_test"): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = jsonB64u({ alg: "RS256", typ: "JWT", kid: "kid-mp-1" });
  const payload = jsonB64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub,
    iat: now - 10,
    exp: now + 3600,
    auth_time: now - 10,
    email: "member@example.com",
    email_verified: true,
    firebase: { sign_in_provider: "password" },
  });
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", testKey.privateKey, new TextEncoder().encode(`${header}.${payload}`))
  );
  return `${header}.${payload}.${b64u(sig)}`;
}

function makeDoStub(): WorkerEnv["QUOTA_LEDGER_DO"] {
  return {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const pathname = new URL(typeof input === "string" ? input : input.url).pathname;
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        if (pathname === "/rate-check") return Response.json({ allowed: true, retryAfterSeconds: 0 });
        if (pathname === "/reserve") {
          return Response.json({
            ok: true,
            reservationId: body.reservationId,
            remainingDaily: 100,
            resetAt: new Date(Date.now() + 60_000).toISOString(),
          });
        }
        return Response.json({ ok: true, settled: true, released: true });
      },
    }),
  };
}

test("Worker POST /search enforces auth, validation, size cap, provider routing, fallback, and secret isolation", async () => {
  const token = await makeToken("uid_search_integ");

  // Unauthenticated rejected
  const unauth = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ query: "hello" }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, TAVILY_API_KEY: "tvly-secret1234567890", QUOTA_LEDGER_DO: makeDoStub() },
    async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      throw new Error("Upstream search must not be called unauthenticated");
    }
  );
  assert.equal(unauth.status, 401);

  // Invalid provider rejected with 400
  const invalidProvider = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/search`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ query: "hello", provider: "bing_invalid" }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, TAVILY_API_KEY: "tvly-secret1234567890", QUOTA_LEDGER_DO: makeDoStub() },
    async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      throw new Error("Must not call upstream for invalid search provider");
    }
  );
  assert.equal(invalidProvider.status, 400);

  // Oversized request rejected with 413
  const tooLarge = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/search`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ query: "a".repeat(35_000) }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, TAVILY_API_KEY: "tvly-secret1234567890", QUOTA_LEDGER_DO: makeDoStub() },
    async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      throw new Error("Must not call upstream for oversized search payload");
    }
  );
  assert.equal(tooLarge.status, 413);

  // Authenticated Tavily fails (429) -> falls back to Brave, ignores frontend-supplied apiKey, returns X-Jarvis-Provider
  let seenTavilyAuth = "";
  let seenBraveToken = "";
  const okSearch = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/search`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ query: "latest AI", provider: "auto", apiKey: "client-injected-key" }),
    }),
    {
      FIREBASE_PROJECT_ID: PROJECT_ID,
      TAVILY_API_KEY: "tvly-serversecret123456",
      BRAVE_API_KEY: "BSAserversecret123456",
      QUOTA_LEDGER_DO: makeDoStub(),
    },
    async (input, init) => {
      const url = String(input);
      if (url === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      if (url.includes("api.tavily.com/search")) {
        seenTavilyAuth = new Headers(init?.headers).get("Authorization") || "";
        return new Response("tvly-serversecret123456", { status: 429 });
      }
      if (url.includes("api.search.brave.com/res/v1/web/search")) {
        seenBraveToken = new Headers(init?.headers).get("X-Subscription-Token") || "";
        return Response.json({
          web: { results: [{ title: "Brave Result", url: "https://example.com/b", description: "desc" }] },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    }
  );
  assert.equal(okSearch.status, 200);
  assert.equal(okSearch.headers.get("X-Jarvis-Provider"), "brave");
  assert.equal(seenTavilyAuth, "Bearer tvly-serversecret123456");
  assert.equal(seenBraveToken, "BSAserversecret123456");
  const searchJson = (await okSearch.json()) as { provider: string; fallbackUsed: boolean; results: Array<{ url: string }> };
  assert.equal(searchJson.provider, "brave");
  assert.equal(searchJson.fallbackUsed, true);
  assert.equal(searchJson.results[0].url, "https://example.com/b");
});

test("Worker routes every supported AI provider independently and Auto discovers unlisted providers", async () => {
  const token = await makeToken("uid_all_providers");
  const providers: Array<{
    provider: string;
    envKey: keyof WorkerEnv;
    secret: string;
    expectedHost: string;
    model: string;
  }> = [
    { provider: "groq", envKey: "GROQ_API_KEY", secret: "gsk_test_key_1234567890", expectedHost: "api.groq.com", model: "llama-3.3-70b-versatile" },
    { provider: "kilo", envKey: "KILO_API_KEY", secret: "kilo_test_key_1234567890", expectedHost: "api.kilo.ai", model: "kilo-auto/balanced" },
    { provider: "openai", envKey: "OPENAI_API_KEY", secret: "sk-openai-test-1234567890", expectedHost: "api.openai.com", model: "gpt-4o-mini" },
    { provider: "openrouter", envKey: "OPENROUTER_API_KEY", secret: "sk-or-v1-test1234567890", expectedHost: "openrouter.ai", model: "openai/gpt-4o-mini" },
    { provider: "deepseek", envKey: "DEEPSEEK_API_KEY", secret: "sk-ds-test-1234567890", expectedHost: "api.deepseek.com", model: "deepseek-chat" },
    { provider: "xai", envKey: "XAI_API_KEY", secret: "xai-test-key-1234567890", expectedHost: "api.x.ai", model: "grok-2-latest" },
    { provider: "gemini", envKey: "GEMINI_API_KEY", secret: "AIzaTestGemini1234567890", expectedHost: "generativelanguage.googleapis.com", model: "gemini-2.0-flash" },
  ];

  for (const p of providers) {
    let hitUrl = "";
    const env: WorkerEnv = {
      FIREBASE_PROJECT_ID: PROJECT_ID,
      QUOTA_LEDGER_DO: makeDoStub(),
      // Preference omits this provider intentionally when testing Auto fallback discovery:
      DEFAULT_PROVIDER_ORDER: "groq",
      [p.envKey]: p.secret,
    };
    const res = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
        body: JSON.stringify({
          provider: "auto",
          model: p.model,
          messages: [{ role: "user", content: "ping" }],
        }),
      }),
      env,
      async (input, init) => {
        const url = String(input);
        if (url === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
        hitUrl = url;
        assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer ${p.secret}`);
        const sentBody = String(init?.body || "");
        assert.equal(sentBody.includes('"provider"'), false, "provider field must be stripped before upstream");
        return Response.json({ choices: [{ message: { role: "assistant", content: "ok" } }] });
      }
    );
    assert.equal(res.status, 200, `Expected 200 for ${p.provider}`);
    assert.equal(res.headers.get("X-Jarvis-Provider"), p.provider);
    assert.equal(res.headers.get("X-Jarvis-Model"), p.model);
    assert.ok(hitUrl.includes(p.expectedHost), `Expected host ${p.expectedHost}, got ${hitUrl}`);
  }

  // Invalid provider returns 400
  const bad = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ provider: "unknown_vendor", model: "m-1", messages: [{ role: "user", content: "hi" }] }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, GROQ_API_KEY: "gsk_test_1234567890", QUOTA_LEDGER_DO: makeDoStub() },
    async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      throw new Error("Must not call upstream for invalid provider");
    }
  );
  assert.equal(bad.status, 400);

  // Explicit unconfigured provider returns 503 with provider-specific error (no secret leak)
  const missingKilo = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ provider: "kilo", model: "kilo-auto/balanced", messages: [{ role: "user", content: "hi" }] }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, GROQ_API_KEY: "gsk_test_1234567890", QUOTA_LEDGER_DO: makeDoStub() },
    async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      throw new Error("Must not fall back to Groq when Kilo is explicitly selected");
    }
  );
  assert.equal(missingKilo.status, 503);
  const missingText = await missingKilo.text();
  assert.match(missingText, /Kilo Gateway API key is not configured/i);
  assert.equal(missingText.includes("gsk_test_1234567890"), false);
});

test("Worker GET /models?provider=... routes each provider independently, POST /search supports Exa & unconfigured 503, and SSE commits quota", async () => {
  const token = await makeToken("uid_models_and_sse");

  // 1. GET /models?provider=... for each supported Worker provider
  const modelRoutes: Array<{ provider: string; envKey: keyof WorkerEnv; secret: string; host: string }> = [
    { provider: "groq", envKey: "GROQ_API_KEY", secret: "gsk_models_1234567890", host: "api.groq.com" },
    { provider: "kilo", envKey: "KILO_API_KEY", secret: "kilo_models_1234567890", host: "api.kilo.ai" },
    { provider: "openai", envKey: "OPENAI_API_KEY", secret: "sk-models-1234567890", host: "api.openai.com" },
    { provider: "openrouter", envKey: "OPENROUTER_API_KEY", secret: "sk-or-v1-models1234567890", host: "openrouter.ai" },
    { provider: "deepseek", envKey: "DEEPSEEK_API_KEY", secret: "sk-ds-models1234567890", host: "api.deepseek.com" },
    { provider: "xai", envKey: "XAI_API_KEY", secret: "xai-models-1234567890", host: "api.x.ai" },
    { provider: "gemini", envKey: "GEMINI_API_KEY", secret: "AIzaModelsTest1234567890", host: "generativelanguage.googleapis.com" },
  ];
  for (const m of modelRoutes) {
    let hit = "";
    const res = await handleWorkerRequest(
      new Request(`${WORKER_ORIGIN}/models?provider=${m.provider}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}`, Origin: "https://localhost" },
      }),
      { FIREBASE_PROJECT_ID: PROJECT_ID, QUOTA_LEDGER_DO: makeDoStub(), [m.envKey]: m.secret },
      async (input) => {
        const u = String(input);
        if (u === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
        hit = u;
        return Response.json({ data: [{ id: `${m.provider}-m1` }] });
      }
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-Jarvis-Provider"), m.provider);
    assert.ok(hit.includes(m.host), `Expected ${m.host} in ${hit}`);
  }

  // 2. POST /search Exa-specific routing
  let exaKeyHeader = "";
  const exaRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/search`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ query: "neural nets", provider: "exa", maxResults: 2 }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, EXA_API_KEY: "exa-secret-123456", QUOTA_LEDGER_DO: makeDoStub() },
    async (input, init) => {
      const u = String(input);
      if (u === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      assert.equal(u, "https://api.exa.ai/search");
      exaKeyHeader = new Headers(init?.headers).get("x-api-key") || "";
      return Response.json({
        results: [{ title: "Exa Paper", url: "https://example.com/exa", highlights: ["highlight text"] }],
      });
    }
  );
  assert.equal(exaRes.status, 200);
  assert.equal(exaRes.headers.get("X-Jarvis-Provider"), "exa");
  assert.equal(exaKeyHeader, "exa-secret-123456");

  // 3. POST /search with no search credentials returns 503
  const noSearchRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/search`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ query: "hello" }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, QUOTA_LEDGER_DO: makeDoStub() },
    async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      throw new Error("Must not call upstream without search credentials");
    }
  );
  assert.equal(noSearchRes.status, 503);

  // 4. SSE streaming response commits quota once and preserves X-Jarvis-Provider / X-Jarvis-Model
  let sseCommits = 0;
  let sseReleases = 0;
  const sseDo: WorkerEnv["QUOTA_LEDGER_DO"] = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (input: string | Request, init?: RequestInit) => {
        const pathname = new URL(typeof input === "string" ? input : input.url).pathname;
        const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
        if (pathname === "/rate-check") return Response.json({ allowed: true });
        if (pathname === "/reserve") {
          return Response.json({
            ok: true,
            reservationId: body.reservationId,
            remainingDaily: 9,
            resetAt: "2026-12-27T00:00:00.000Z",
          });
        }
        if (pathname === "/commit") {
          sseCommits += 1;
          return Response.json({ ok: true, settled: true });
        }
        if (pathname === "/release") {
          sseReleases += 1;
          return Response.json({ ok: true, released: true });
        }
        return Response.json({ ok: true });
      },
    }),
  };
  const sseRes = await handleWorkerRequest(
    new Request(`${WORKER_ORIGIN}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Origin: "https://localhost" },
      body: JSON.stringify({ provider: "groq", model: "llama-3.3-70b-versatile", stream: true, messages: [{ role: "user", content: "hi" }] }),
    }),
    { FIREBASE_PROJECT_ID: PROJECT_ID, GROQ_API_KEY: "gsk_sse_1234567890", QUOTA_LEDGER_DO: sseDo },
    async (input) => {
      if (String(input) === JWKS_URL) return Response.json({ keys: [testKey.publicJwk] });
      return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }
  );
  assert.equal(sseRes.status, 200);
  assert.equal(sseRes.headers.get("X-Jarvis-Provider"), "groq");
  assert.equal(sseRes.headers.get("X-Jarvis-Model"), "llama-3.3-70b-versatile");
  assert.equal(sseCommits, 1);
  assert.equal(sseReleases, 0);
  assert.ok((await sseRes.text()).includes("[DONE]"));
});
