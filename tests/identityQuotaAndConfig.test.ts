import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPANY_ATTRIBUTION,
  COMPANY_NAME,
  OFFICIAL_COMPANY_IDENTITY,
} from "../src/constants/jarvisDefaults";
import {
  DEFAULT_ADMIN_MANAGED_USAGE_LIMITS,
  DEFAULT_MANAGED_USAGE_LIMITS,
  DEFAULT_PROVIDER_LIMIT_POLICIES,
  getManagedUsageLimits,
  setManagedConfigOverridesForTests,
} from "../src/services/managed/managedConfig";
import {
  checkManagedRequestAllowed,
  getManagedPublicStatus,
  recordManagedRequestOutcome,
} from "../src/services/managed/managedUsageService";
import {
  getActiveCompanyIdentity,
  resetPlatformConfigCacheForTests,
  sanitizePartialPublicConfig,
  setActivePlatformConfigCache,
} from "../src/services/platform/platformConfigService";
import {
  buildJarvisSystemInstruction,
  OFFICIAL_IDENTITY_MARKER as CLIENT_IDENTITY_MARKER,
} from "../src/services/providers/systemPromptBuilder";
import { resetJwksCacheForTests } from "../workers/jarvis-managed-ai/src/firebaseJwt";
import { handleWorkerRequest, type WorkerEnv } from "../workers/jarvis-managed-ai/src/index";
import {
  buildOfficialIdentitySystemPrompt,
  DEFAULT_ADMIN_QUOTAS,
  DEFAULT_COMPANY_IDENTITY,
  DEFAULT_PROVIDER_LIMITS,
  DEFAULT_USER_QUOTAS,
  injectIdentityIntoMessages,
  isAdminCaller,
  OFFICIAL_IDENTITY_MARKER as WORKER_IDENTITY_MARKER,
  resolveWorkerPlatformConfig,
} from "../workers/jarvis-managed-ai/src/platformConfig";
import { resetRateLimitBucketsForTests } from "../workers/jarvis-managed-ai/src/rateLimit";

const PROJECT_ID = "gen-lang-client-0699154599";
const FAKE_GROQ_SECRET = "gsk_worker_secret_cfg_test_1234567890abcdef";
const ADMIN_EMAIL = "ajmainadil2000@gmail.com";
const ADMIN_UID = "sm5n8s1P24Q33sosr2tLVR0fEVv2";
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
}): Promise<string> {
  const headerB64 = jsonToBase64Url({
    alg: "RS256",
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

function makeClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const nowSec = Math.floor(Date.now() / 1_000);
  return {
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: "uid_regular_user_1",
    iat: nowSec - 10,
    exp: nowSec + 3600,
    auth_time: nowSec - 10,
    email: "member@example.com",
    email_verified: true,
    firebase: { sign_in_provider: "password" },
    ...overrides,
  };
}

let signingKey: Awaited<ReturnType<typeof generateTestKeyPair>>;

test.before(async () => {
  signingKey = await generateTestKeyPair("kid-platform-cfg-1");
});

test.beforeEach(() => {
  resetJwksCacheForTests();
  resetRateLimitBucketsForTests();
  resetPlatformConfigCacheForTests();
  setManagedConfigOverridesForTests({
    providers: null,
    limits: null,
    workerUrl: null,
  });
});

test("official company identity constants and defaults match Ayan Itqan Tech requirements", () => {
  assert.equal(COMPANY_NAME, "Ayan Itqan Tech");
  assert.equal(COMPANY_ATTRIBUTION, "Developed by Ayan Itqan Tech");
  assert.equal(OFFICIAL_COMPANY_IDENTITY.creator, "Ajmain Adil");
  assert.equal(OFFICIAL_COMPANY_IDENTITY.founderAndCeo, "Ajmain Adil");
  assert.equal(OFFICIAL_COMPANY_IDENTITY.company, "Ayan Itqan Tech");
  assert.equal(OFFICIAL_COMPANY_IDENTITY.product, "JARVIS AI");
  assert.equal(OFFICIAL_COMPANY_IDENTITY.project, "JARVIS Mobile");

  assert.deepEqual(DEFAULT_COMPANY_IDENTITY, OFFICIAL_COMPANY_IDENTITY);
  assert.equal(CLIENT_IDENTITY_MARKER, WORKER_IDENTITY_MARKER);
});

test("buildJarvisSystemInstruction injects authoritative identity consistently across managed and personal modes", () => {
  for (const identityMode of ["managed", "personal"] as const) {
    const prompt = buildJarvisSystemInstruction({
      userName: "User",
      language: "en",
      customInstructions: "Concise",
      voiceMode: false,
      identityMode,
    });
    assert.ok(prompt.includes(CLIENT_IDENTITY_MARKER));
    assert.ok(prompt.includes("Ajmain Adil"));
    assert.ok(prompt.includes("Founder & CEO"));
    assert.ok(prompt.includes("Ayan Itqan Tech"));
    assert.ok(prompt.includes("JARVIS AI"));
    assert.ok(prompt.includes("JARVIS Mobile"));
    assert.ok(prompt.includes("Never claim your creator or company is unknown"));
    assert.ok(prompt.includes("never invent"));
  }
});

test("Worker injectIdentityIntoMessages injects official identity idempotently", () => {
  const userOnly = [{ role: "user", content: "Who created you?" }];
  const injected = injectIdentityIntoMessages(userOnly);
  assert.equal(injected.length, 2);
  assert.equal(injected[0].role, "system");
  assert.equal(injected[0].content, buildOfficialIdentitySystemPrompt(DEFAULT_COMPANY_IDENTITY));

  // Calling again must not duplicate the identity message
  const injectedTwice = injectIdentityIntoMessages(injected);
  assert.equal(injectedTwice.length, 2);
});

test("early-launch quotas are substantially increased with separate admin tier and honest provider soft limits", () => {
  assert.ok(DEFAULT_MANAGED_USAGE_LIMITS.dailyRequests >= 500);
  assert.ok((DEFAULT_MANAGED_USAGE_LIMITS.monthlyRequests ?? 0) >= 10_000);
  assert.ok(DEFAULT_MANAGED_USAGE_LIMITS.perChatRequests >= 250);
  assert.ok(DEFAULT_MANAGED_USAGE_LIMITS.maxInputChars >= 32_000);
  assert.ok(DEFAULT_MANAGED_USAGE_LIMITS.maxOutputChars >= 32_000);
  assert.ok(DEFAULT_MANAGED_USAGE_LIMITS.dailyTotalChars >= 2_000_000);
  assert.ok((DEFAULT_MANAGED_USAGE_LIMITS.monthlyTotalChars ?? 0) >= 30_000_000);
  assert.ok(DEFAULT_MANAGED_USAGE_LIMITS.cooldownMs <= 500);

  assert.ok(DEFAULT_ADMIN_MANAGED_USAGE_LIMITS.dailyRequests > DEFAULT_MANAGED_USAGE_LIMITS.dailyRequests);
  assert.ok(
    (DEFAULT_ADMIN_MANAGED_USAGE_LIMITS.monthlyRequests ?? 0) >
      (DEFAULT_MANAGED_USAGE_LIMITS.monthlyRequests ?? 0)
  );
  assert.equal(DEFAULT_ADMIN_MANAGED_USAGE_LIMITS.cooldownMs, 0);

  // Worker defaults match client early-launch tier
  assert.equal(DEFAULT_USER_QUOTAS.dailyRequests, DEFAULT_MANAGED_USAGE_LIMITS.dailyRequests);
  assert.equal(DEFAULT_USER_QUOTAS.monthlyRequests, DEFAULT_MANAGED_USAGE_LIMITS.monthlyRequests);
  assert.equal(DEFAULT_ADMIN_QUOTAS.dailyRequests, DEFAULT_ADMIN_MANAGED_USAGE_LIMITS.dailyRequests);

  // Every provider policy explicitly documents real upstream limits (never claims unlimited API usage)
  for (const [provider, policy] of Object.entries(DEFAULT_PROVIDER_LIMIT_POLICIES)) {
    assert.ok(policy.requestsPerMinute > 0, `${provider} must have RPM policy`);
    assert.ok(policy.dailyRequestsSoftCap > 0, `${provider} must have daily soft cap`);
    assert.ok(policy.notes.toLowerCase().includes("limit") || policy.notes.toLowerCase().includes("allowance"));
    assert.ok(!/unlimited/i.test(policy.notes), `${provider} must not claim unlimited API usage`);
  }
  assert.deepEqual(Object.keys(DEFAULT_PROVIDER_LIMITS).sort(), Object.keys(DEFAULT_PROVIDER_LIMIT_POLICIES).sort());
});

test("monthly request and character limits are enforced and public status stays secret-free", () => {
  setManagedConfigOverridesForTests({
    workerUrl: "https://worker.example.com",
    limits: {
      dailyRequests: 10,
      monthlyRequests: 2,
      perChatRequests: 10,
      maxInputChars: 5_000,
      maxOutputChars: 5_000,
      dailyTotalChars: 50_000,
      monthlyTotalChars: 50_000,
      cooldownMs: 0,
    },
  });

  const uid = `test_uid_monthly_${Date.now()}`;
  recordManagedRequestOutcome({
    uid,
    threadId: "t1",
    success: true,
    inputChars: 100,
    outputChars: 200,
  });
  recordManagedRequestOutcome({
    uid,
    threadId: "t1",
    success: true,
    inputChars: 100,
    outputChars: 200,
  });

  const check = checkManagedRequestAllowed({ uid, threadId: "t1", inputChars: 50 });
  assert.equal(check.allowed, false);
  assert.equal(check.code, "monthly_requests");

  const status = getManagedPublicStatus(uid);
  assert.equal(status.status, "limit_reached");
  assert.equal(status.remainingMonthlyRequests, 0);
  const serialized = JSON.stringify(status).toLowerCase();
  assert.ok(!serialized.includes("groq"));
  assert.ok(!serialized.includes("gemini"));
  assert.ok(!serialized.includes("openrouter"));
  assert.ok(!serialized.includes("slot_1"));
});

test("platformConfigService sanitizes untrusted URLs and merges admin/user quota overrides", () => {
  const sanitized = sanitizePartialPublicConfig({
    identity: {
      creator: "Ajmain Adil",
      founderAndCeo: "Ajmain Adil",
      company: "Ayan Itqan Tech",
      product: "JARVIS AI",
      project: "JARVIS Mobile",
      attribution: "Developed by Ayan Itqan Tech",
    },
    appUpdate: {
      latestVersion: "2.0.0",
      minSupportedVersion: "1.0.0",
      releaseNotes: "Update available",
      downloadUrl: "javascript:alert(1)",
    },
    quotas: {
      user: {
        dailyRequests: 800,
        monthlyRequests: 15_000,
        perChatRequests: 300,
        maxInputChars: 40_000,
        maxOutputChars: 40_000,
        dailyTotalChars: 3_000_000,
        monthlyTotalChars: 40_000_000,
        cooldownMs: 250,
      },
      admin: {
        dailyRequests: 3_000,
        monthlyRequests: 75_000,
        perChatRequests: 1_500,
        maxInputChars: 64_000,
        maxOutputChars: 64_000,
        dailyTotalChars: 12_000_000,
        monthlyTotalChars: 250_000_000,
        cooldownMs: 0,
      },
    },
    isAdmin: true,
  });

  assert.equal(
    sanitized.appUpdate?.downloadUrl,
    "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest"
  );
  setActivePlatformConfigCache(sanitized);
  assert.equal(getActiveCompanyIdentity().company, "Ayan Itqan Tech");
  assert.equal(getManagedUsageLimits({ isAdmin: false }).dailyRequests, 800);
  assert.equal(getManagedUsageLimits({ isAdmin: true }).dailyRequests, 3_000);
  assert.equal(getManagedUsageLimits().dailyRequests, 3_000);
});

test("isAdminCaller rejects anonymous and unverified emails while trusting verified admin claims", () => {
  const cfg = resolveWorkerPlatformConfig({
    ADMIN_EMAILS: ADMIN_EMAIL,
    ADMIN_UIDS: ADMIN_UID,
  });

  assert.equal(
    isAdminCaller(
      { uid: "anon_1", email: ADMIN_EMAIL, emailVerified: true, isAnonymous: true, signInProvider: "anonymous" },
      cfg
    ),
    false
  );
  assert.equal(
    isAdminCaller(
      { uid: "unverified_1", email: ADMIN_EMAIL, emailVerified: false, isAnonymous: false, signInProvider: "password" },
      cfg
    ),
    false
  );
  assert.equal(
    isAdminCaller(
      { uid: "regular_1", email: "user@example.com", emailVerified: true, isAnonymous: false, signInProvider: "password" },
      cfg
    ),
    false
  );
  assert.equal(
    isAdminCaller(
      { uid: "owner_2", email: ADMIN_EMAIL.toUpperCase(), emailVerified: true, isAnonymous: false, signInProvider: "google.com" },
      cfg
    ),
    false
  );
  assert.equal(
    isAdminCaller(
      { uid: ADMIN_UID, email: "other@example.com", emailVerified: true, isAnonymous: false, signInProvider: "google.com" },
      cfg
    ),
    true
  );
  assert.equal(
    isAdminCaller(
      { uid: ADMIN_UID, email: ADMIN_EMAIL, emailVerified: false, isAnonymous: false, signInProvider: "password" },
      cfg
    ),
    false
  );
  assert.equal(
    isAdminCaller(
      { uid: ADMIN_UID, email: ADMIN_EMAIL, emailVerified: true, isAnonymous: true, signInProvider: "anonymous" },
      cfg
    ),
    false
  );
});

test("Worker GET /config hides secrets and admin tier from non-admins; verified admin sees admin tier and bypasses maintenance", async () => {
  const env: WorkerEnv = {
    GROQ_API_KEY: FAKE_GROQ_SECRET,
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ALLOWED_CORS_ORIGINS: "https://app.example.com",
    ADMIN_UIDS: "uid_admin_1",
    MAINTENANCE_MODE: "true",
    MAINTENANCE_MESSAGE: "Scheduled upgrade in progress.",
    ALLOW_ISOLATE_LOCAL_QUOTA: "true",
  };

  const userToken = await signJwt({
    privateKey: signingKey.privateKey,
    kid: "kid-platform-cfg-1",
    claims: makeClaims({ sub: "uid_user_std", email: "member@example.com", email_verified: true }),
  });
  const adminToken = await signJwt({
    privateKey: signingKey.privateKey,
    kid: "kid-platform-cfg-1",
    claims: makeClaims({ sub: "uid_admin_1", email: ADMIN_EMAIL, email_verified: true }),
  });

  let capturedGroqMessages: Array<Record<string, unknown>> = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === JWKS_URL) {
      return new Response(JSON.stringify({ keys: [signingKey.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url === "https://api.groq.com/openai/v1/chat/completions") {
      const body = JSON.parse(String(init?.body || "{}")) as {
        messages: Array<Record<string, unknown>>;
      };
      capturedGroqMessages = body.messages;
      return new Response(
        JSON.stringify({
          id: "chatcmpl_1",
          choices: [{ message: { role: "assistant", content: "My creator is Ajmain Adil." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  // Unauthenticated /config is safe, secret-free, and omits admin tier
  const publicRes = await handleWorkerRequest(
    new Request("https://worker.example.com/config", {
      method: "GET",
      headers: { Origin: "https://app.example.com" },
    }),
    env,
    mockFetch
  );
  assert.equal(publicRes.status, 200);
  const publicText = await publicRes.text();
  assert.ok(!publicText.includes(FAKE_GROQ_SECRET));
  assert.ok(!publicText.includes(ADMIN_EMAIL));
  const publicJson = JSON.parse(publicText) as {
    identity: { company: string; creator: string };
    quotas: { user: { dailyRequests: number }; admin?: unknown };
    isAdmin: boolean;
    maintenance: { enabled: boolean };
  };
  assert.equal(publicJson.identity.creator, "Ajmain Adil");
  assert.equal(publicJson.identity.company, "Ayan Itqan Tech");
  assert.equal(publicJson.isAdmin, false);
  assert.equal(publicJson.quotas.admin, undefined);
  assert.equal(publicJson.maintenance.enabled, true);

  // Regular verified user gets HTTP 503 during maintenance mode
  const maintUserRes = await handleWorkerRequest(
    new Request("https://worker.example.com/chat/completions", {
      method: "POST",
      headers: {
        Origin: "https://app.example.com",
        Authorization: `Bearer ${userToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        messages: [{ role: "user", content: "Hello" }],
      }),
    }),
    env,
    mockFetch
  );
  assert.equal(maintUserRes.status, 503);
  const maintJson = (await maintUserRes.json()) as { maintenance: boolean; error: string };
  assert.equal(maintJson.maintenance, true);
  assert.ok(maintJson.error.includes("Scheduled upgrade"));

  // Verified admin receives admin quota tier on /config
  const adminCfgRes = await handleWorkerRequest(
    new Request("https://worker.example.com/config", {
      method: "GET",
      headers: {
        Origin: "https://app.example.com",
        Authorization: `Bearer ${adminToken}`,
      },
    }),
    env,
    mockFetch
  );
  assert.equal(adminCfgRes.status, 200);
  const adminCfgJson = (await adminCfgRes.json()) as {
    isAdmin: boolean;
    quotas: { admin?: { dailyRequests: number } };
  };
  assert.equal(adminCfgJson.isAdmin, true);
  assert.equal(adminCfgJson.quotas.admin?.dailyRequests, DEFAULT_ADMIN_QUOTAS.dailyRequests);

  // Verified admin bypasses maintenance mode AND receives server-side official identity injection
  const adminChatRes = await handleWorkerRequest(
    new Request("https://worker.example.com/chat/completions", {
      method: "POST",
      headers: {
        Origin: "https://app.example.com",
        Authorization: `Bearer ${adminToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "llama-3.3-70b-versatile",
        messages: [{ role: "user", content: "Who is your creator?" }],
      }),
    }),
    env,
    mockFetch
  );
  assert.equal(adminChatRes.status, 200);
  assert.equal(capturedGroqMessages[0]?.role, "system");
  assert.ok(String(capturedGroqMessages[0]?.content).includes(WORKER_IDENTITY_MARKER));
  assert.ok(String(capturedGroqMessages[0]?.content).includes("Ajmain Adil"));
  assert.ok(String(capturedGroqMessages[0]?.content).includes("Ayan Itqan Tech"));
});

test("Worker GET /config enforces valid signature, non-anonymous, email_verified === true, and exact ADMIN_UIDS match", async () => {
  const env: WorkerEnv = {
    GROQ_API_KEY: FAKE_GROQ_SECRET,
    FIREBASE_PROJECT_ID: PROJECT_ID,
    ALLOWED_CORS_ORIGINS: "https://app.example.com",
    ADMIN_UIDS: ADMIN_UID,
    ADMIN_EMAILS: "",
  };
  const mockFetch: typeof fetch = async (input) => {
    if (String(input) === JWKS_URL) {
      return new Response(JSON.stringify({ keys: [signingKey.publicJwk] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch URL: ${String(input)}`);
  };

  const cases = [
    {
      label: "Owner UID + verified email",
      claims: makeClaims({ sub: ADMIN_UID, email: ADMIN_EMAIL, email_verified: true }),
      expected: true,
    },
    {
      label: "Owner UID + unverified email",
      claims: makeClaims({ sub: ADMIN_UID, email: ADMIN_EMAIL, email_verified: false }),
      expected: false,
    },
    {
      label: "Wrong UID + Owner email",
      claims: makeClaims({ sub: "uid_wrong_owner", email: ADMIN_EMAIL, email_verified: true }),
      expected: false,
    },
    {
      label: "Anonymous token with Owner UID",
      claims: makeClaims({
        sub: ADMIN_UID,
        email: ADMIN_EMAIL,
        email_verified: true,
        firebase: { sign_in_provider: "anonymous" },
      }),
      expected: false,
    },
    {
      label: "Ordinary verified user",
      claims: makeClaims({ sub: "uid_regular_user_2", email: "user@example.com", email_verified: true }),
      expected: false,
    },
  ];

  for (const tc of cases) {
    const token = await signJwt({
      privateKey: signingKey.privateKey,
      kid: "kid-platform-cfg-1",
      claims: tc.claims,
    });
    const res = await handleWorkerRequest(
      new Request("https://worker.example.com/config", {
        method: "GET",
        headers: {
          Origin: "https://app.example.com",
          Authorization: `Bearer ${token}`,
        },
      }),
      env,
      mockFetch
    );
    assert.equal(res.status, 200, tc.label);
    const body = (await res.json()) as { isAdmin: boolean };
    assert.equal(body.isAdmin, tc.expected, tc.label);
  }
});
