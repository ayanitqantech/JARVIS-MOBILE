import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import {
  getAiExecutionMode,
  saveAiExecutionMode,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import {
  executeManagedTextCapability,
  getManagedSlotStatusForTests,
  redactManagedSecrets,
  resetManagedPoolHealthForTests,
} from "../src/services/managed/managedAiService";
import {
  decodeManagedKeyValue,
  encodeObfuscatedManagedValue,
  getManagedWorkerUrl,
  isManagedAiConfigured,
  setManagedConfigOverridesForTests,
} from "../src/services/managed/managedConfig";
import {
  checkManagedRequestAllowed,
  enforceManagedOutputCharLimit,
  getLocalDateKey,
  getManagedPublicStatus,
  getManagedUsageSnapshot,
  getPersonalUsageSnapshot,
  recordManagedRequestOutcome,
  recordPersonalRequestOutcome,
} from "../src/services/managed/managedUsageService";
import { classifyRequest } from "../src/services/neural/requestClassifier";
import { setUniversalFetchForTests } from "../src/services/providers/universalHttp";
import {
  ensureUniversalProvidersInitialized,
  saveProviderKeySlot,
} from "../src/services/providers/universalProviderService";

const TEST_UID = "test_dual_mode_managed_ai";

function makeModelsResponse(ids: string[]): Response {
  return new Response(
    JSON.stringify({
      data: ids.map((id) => ({
        id,
        name: id,
        context_length: 128000,
        owned_by: "test",
      })),
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

function makeOpenAiSse(model: string, text: string): Response {
  const payload = [
    `data: ${JSON.stringify({ id: "c1", model, choices: [{ delta: { content: text } }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(payload, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test.beforeEach(() => {
  wipeUidAccountData(TEST_UID);
  resetManagedPoolHealthForTests();
  setManagedConfigOverridesForTests({
    providers: null,
    limits: null,
    workerUrl: undefined,
  });
  setUniversalFetchForTests(null);
  setApiClientFetchForTests(null);
  setApiClientTokenProviderForTests(null);
});

test.afterEach(() => {
  resetManagedPoolHealthForTests();
  setManagedConfigOverridesForTests({
    providers: null,
    limits: null,
    workerUrl: undefined,
  });
  setUniversalFetchForTests(null);
  setApiClientFetchForTests(null);
  setApiClientTokenProviderForTests(null);
});

test("managed obfuscation helper roundtrips and secret redaction scrubs managed tokens", () => {
  const fakeSecret = "gsk_fake_managed_test_token_99887766";
  const encoded = encodeObfuscatedManagedValue(fakeSecret);
  assert.ok(encoded.startsWith("obf1:"));
  assert.equal(encoded.includes(fakeSecret), false);
  assert.equal(decodeManagedKeyValue(encoded), fakeSecret);

  setManagedConfigOverridesForTests({
    providers: [
      {
        providerId: "groq",
        protocol: "openai_chat",
        baseUrl: "https://api.groq.com/openai/v1",
        enabled: true,
        priority: 1,
        capabilities: { chat: true },
        keySlots: [
          {
            slotId: "slot_1",
            priority: 1,
            rawOrObfuscatedKey: encoded,
            enabled: true,
          },
        ],
      },
    ],
  });

  const redacted = redactManagedSecrets(`Error using key ${fakeSecret} in header`);
  assert.equal(redacted.includes(fakeSecret), false);
  assert.ok(redacted.includes("[REDACTED]"));
});

test("5-key rotation marks 401 invalid, 403 forbidden, 429 cooldown, 5xx failover, and succeeds on slot 5", async () => {
  const keys = [
    "fake_slot_1_401_key_aaaa",
    "fake_slot_2_403_key_bbbb",
    "fake_slot_3_429_key_cccc",
    "fake_slot_4_500_key_dddd",
    "fake_slot_5_ok__key_eeee",
  ];

  setManagedConfigOverridesForTests({
    providers: [
      {
        providerId: "groq",
        protocol: "openai_chat",
        baseUrl: "https://api.groq.com/openai/v1",
        enabled: true,
        priority: 1,
        capabilities: { chat: true },
        keySlots: keys.map((k, idx) => ({
          slotId: `slot_${idx + 1}`,
          priority: idx + 1,
          rawOrObfuscatedKey: k,
          enabled: true,
        })),
      },
    ],
    limits: { cooldownMs: 0 },
  });

  const seenAuthKeys: string[] = [];
  setUniversalFetchForTests(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = new Headers(init?.headers);
    const auth = (headers.get("authorization") || "").replace(/^Bearer\s+/i, "");

    if (url.endsWith("/models")) {
      return makeModelsResponse(["live-alpha-chat"]);
    }
    if (url.endsWith("/chat/completions")) {
      seenAuthKeys.push(auth);
      if (auth === keys[0]) {
        return new Response(JSON.stringify({ error: { message: "Invalid key" } }), { status: 401 });
      }
      if (auth === keys[1]) {
        return new Response(JSON.stringify({ error: { message: "Forbidden" } }), { status: 403 });
      }
      if (auth === keys[2]) {
        return new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
          status: 429,
          headers: { "Retry-After": "12" },
        });
      }
      if (auth === keys[3]) {
        return new Response(JSON.stringify({ error: { message: "Upstream error" } }), { status: 500 });
      }
      return makeOpenAiSse("live-alpha-chat", "Managed hello from slot 5");
    }
    return new Response("{}", { status: 404 });
  });

  const res = await executeManagedTextCapability({
    uid: TEST_UID,
    threadId: "thr_rot",
    capability: "chat",
    messages: [{ role: "user", content: "Hello" }],
    systemInstruction: "You are JARVIS.",
  });

  assert.equal(res.reply, "Managed hello from slot 5");
  assert.equal(res.providerId, "jarvis_managed");
  assert.equal(res.providerLabel, "JARVIS");
  assert.equal(res.modelId, "");
  assert.deepEqual(seenAuthKeys, keys);

  assert.equal(getManagedSlotStatusForTests("groq", "slot_1"), "invalid");
  assert.equal(getManagedSlotStatusForTests("groq", "slot_2"), "forbidden");
  assert.equal(getManagedSlotStatusForTests("groq", "slot_3"), "rate_limited");
  assert.equal(getManagedSlotStatusForTests("groq", "slot_5"), "healthy");
});

test("cross-provider failover succeeds on secondary provider when primary provider exhausts all keys", async () => {
  setManagedConfigOverridesForTests({
    providers: [
      {
        providerId: "groq",
        protocol: "openai_chat",
        baseUrl: "https://api.groq.com/openai/v1",
        enabled: true,
        priority: 1,
        capabilities: { chat: true },
        keySlots: [
          { slotId: "slot_1", priority: 1, rawOrObfuscatedKey: "fake_primary_1_1111", enabled: true },
          { slotId: "slot_2", priority: 2, rawOrObfuscatedKey: "fake_primary_2_2222", enabled: true },
        ],
      },
      {
        providerId: "deepseek",
        protocol: "openai_chat",
        baseUrl: "https://api.deepseek.com",
        enabled: true,
        priority: 2,
        capabilities: { chat: true },
        keySlots: [
          { slotId: "slot_1", priority: 1, rawOrObfuscatedKey: "fake_secondary_1_3333", enabled: true },
        ],
      },
    ],
    limits: { cooldownMs: 0 },
  });

  const hitHosts: string[] = [];
  setUniversalFetchForTests(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    const host = new URL(url).host;
    if (url.endsWith("/models")) {
      return makeModelsResponse([`model-${host}`]);
    }
    if (url.endsWith("/chat/completions")) {
      hitHosts.push(host);
      if (host.includes("groq.com")) {
        return new Response(JSON.stringify({ error: { message: "Outage" } }), { status: 503 });
      }
      return makeOpenAiSse(`model-${host}`, "Secondary provider reply");
    }
    return new Response("{}", { status: 404 });
  });

  const res = await executeManagedTextCapability({
    uid: TEST_UID,
    threadId: "thr_failover",
    capability: "chat",
    messages: [{ role: "user", content: "Ping" }],
    systemInstruction: "You are JARVIS.",
  });

  assert.equal(res.reply, "Secondary provider reply");
  assert.equal(res.providerId, "jarvis_managed");
  assert.equal(res.modelId, "");
  assert.equal(res.fallbackUsed, true);
  assert.ok(hitHosts.includes("api.groq.com"));
  assert.ok(hitHosts.includes("api.deepseek.com"));
});

test("404 triggers one-time catalog refresh and reranks to newly discovered model", async () => {
  setManagedConfigOverridesForTests({
    providers: [
      {
        providerId: "groq",
        protocol: "openai_chat",
        baseUrl: "https://api.groq.com/openai/v1",
        enabled: true,
        priority: 1,
        capabilities: { chat: true },
        keySlots: [
          { slotId: "slot_1", priority: 1, rawOrObfuscatedKey: "fake_404_key_9999", enabled: true },
        ],
      },
    ],
    limits: { cooldownMs: 0 },
  });

  let modelsFetchCount = 0;
  const chatModelsTried: string[] = [];

  setUniversalFetchForTests(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/models")) {
      modelsFetchCount += 1;
      return makeModelsResponse(
        modelsFetchCount === 1 ? ["retired-model-v1"] : ["fresh-model-v2"]
      );
    }
    if (url.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body || "{}"));
      chatModelsTried.push(String(body.model));
      if (body.model === "retired-model-v1") {
        return new Response(JSON.stringify({ error: { message: "Model not found" } }), { status: 404 });
      }
      return makeOpenAiSse("fresh-model-v2", "Recovered after refresh");
    }
    return new Response("{}", { status: 404 });
  });

  const res = await executeManagedTextCapability({
    uid: TEST_UID,
    threadId: "thr_404",
    capability: "chat",
    messages: [{ role: "user", content: "Hello" }],
    systemInstruction: "You are JARVIS.",
  });

  assert.equal(res.reply, "Recovered after refresh");
  assert.equal(modelsFetchCount, 2);
  assert.deepEqual(chatModelsTried, ["retired-model-v1", "fresh-model-v2"]);
});

test("partial streamed output prevents duplicate failover replay across slots", async () => {
  setManagedConfigOverridesForTests({
    providers: [
      {
        providerId: "groq",
        protocol: "openai_chat",
        baseUrl: "https://api.groq.com/openai/v1",
        enabled: true,
        priority: 1,
        capabilities: { chat: true },
        keySlots: [
          { slotId: "slot_1", priority: 1, rawOrObfuscatedKey: "fake_stream_1_1111", enabled: true },
          { slotId: "slot_2", priority: 2, rawOrObfuscatedKey: "fake_stream_2_2222", enabled: true },
        ],
      },
    ],
    limits: { cooldownMs: 0 },
  });

  let completionCalls = 0;
  setUniversalFetchForTests(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/models")) {
      return makeModelsResponse(["stream-model-1"]);
    }
    if (url.endsWith("/chat/completions")) {
      completionCalls += 1;
      const encoder = new TextEncoder();
      let pulled = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (pulled === 0) {
            pulled += 1;
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "s1",
                  model: "stream-model-1",
                  choices: [{ delta: { content: "Partial text " } }],
                })}\n\n`
              )
            );
            return;
          }
          controller.error(new Error("Connection dropped mid-stream"));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return new Response("{}", { status: 404 });
  });

  const chunks: string[] = [];
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_partial",
        capability: "chat",
        messages: [{ role: "user", content: "Stream test" }],
        systemInstruction: "You are JARVIS.",
        onStreamText: (_acc, delta) => chunks.push(delta),
      }),
    /interrupted/i
  );

  assert.equal(completionCalls, 1, "Must not silently replay onto another key after partial stream");
  assert.ok(chunks.length > 0);
});

test("usage limits enforce cooldown, max input, daily requests, per-chat limit, daily chars, output truncation, and midnight reset", () => {
  setManagedConfigOverridesForTests({
    providers: [
      {
        providerId: "groq",
        protocol: "openai_chat",
        baseUrl: "https://api.groq.com/openai/v1",
        enabled: true,
        priority: 1,
        capabilities: { chat: true },
        keySlots: [
          { slotId: "slot_1", priority: 1, rawOrObfuscatedKey: "fake_limit_key_1234", enabled: true },
        ],
      },
    ],
    limits: {
      dailyRequests: 3,
      perChatRequests: 2,
      maxInputChars: 50,
      maxOutputChars: 120,
      dailyTotalChars: 140,
      cooldownMs: 2000,
    },
  });

  const day1 = new Date(2026, 5, 10, 10, 0, 0).getTime();
  const day2 = new Date(2026, 5, 11, 0, 1, 0).getTime();
  assert.notEqual(getLocalDateKey(day1), getLocalDateKey(day2));

  // Max input chars
  assert.equal(
    checkManagedRequestAllowed({ uid: TEST_UID, threadId: "t1", inputChars: 60, nowMs: day1 }).code,
    "max_input_chars"
  );

  // Record 1st request
  recordManagedRequestOutcome({
    uid: TEST_UID,
    threadId: "t1",
    success: true,
    inputChars: 20,
    outputChars: 20,
    nowMs: day1,
  });

  // Cooldown check
  assert.equal(
    checkManagedRequestAllowed({ uid: TEST_UID, threadId: "t1", inputChars: 10, nowMs: day1 + 500 }).code,
    "cooldown"
  );

  // Record 2nd request on same thread
  recordManagedRequestOutcome({
    uid: TEST_UID,
    threadId: "t1",
    success: true,
    inputChars: 20,
    outputChars: 20,
    nowMs: day1 + 3000,
  });

  // Per-chat limit reached on t1
  assert.equal(
    checkManagedRequestAllowed({ uid: TEST_UID, threadId: "t1", inputChars: 10, nowMs: day1 + 6000 }).code,
    "per_chat_requests"
  );

  // Allowed on new thread t2 until daily chars reached (total used so far: 80/140, remaining: 60)
  assert.equal(
    checkManagedRequestAllowed({ uid: TEST_UID, threadId: "t2", inputChars: 40, nowMs: day1 + 6000 }).allowed,
    true
  );
  // Test daily_chars specifically with input <= maxInputChars (50) using a tighter dailyTotalChars window
  setManagedConfigOverridesForTests({
    limits: {
      dailyRequests: 3,
      perChatRequests: 2,
      maxInputChars: 50,
      maxOutputChars: 120,
      dailyTotalChars: 110,
      cooldownMs: 2000,
    },
  });
  assert.equal(
    checkManagedRequestAllowed({ uid: TEST_UID, threadId: "t2", inputChars: 40, nowMs: day1 + 6000 }).code,
    "daily_chars"
  );

  // Record 3rd request -> daily request limit reached
  recordManagedRequestOutcome({
    uid: TEST_UID,
    threadId: "t2",
    success: true,
    inputChars: 10,
    outputChars: 10,
    nowMs: day1 + 6000,
  });
  assert.equal(
    checkManagedRequestAllowed({ uid: TEST_UID, threadId: "t3", inputChars: 10, nowMs: day1 + 9000 }).code,
    "daily_requests"
  );

  // Midnight local timezone reset
  assert.equal(getManagedUsageSnapshot(TEST_UID, day2).totalRequests, 0);
  assert.equal(
    checkManagedRequestAllowed({ uid: TEST_UID, threadId: "t1", inputChars: 10, nowMs: day2 }).allowed,
    true
  );

  // Output char truncation
  const longOutput = "A".repeat(300);
  const truncated = enforceManagedOutputCharLimit(longOutput);
  assert.ok(truncated.length <= 120);
  assert.ok(truncated.includes("shortened"));
});

test("Managed AI and Personal AI usage ledgers and credential pools stay strictly isolated", async () => {
  // No managed keys configured; configure Personal BYOK key only
  setManagedConfigOverridesForTests({ providers: [] });
  assert.equal(isManagedAiConfigured(), false);

  await ensureUniversalProvidersInitialized(TEST_UID);
  await saveProviderKeySlot(TEST_UID, "groq", {
    slotId: "primary",
    apiKey: "gsk_personal_byok_only_556677",
  });

  // Managed AI MUST fail as unconfigured instead of silently borrowing Personal BYOK key
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_iso",
        capability: "chat",
        messages: [{ role: "user", content: "Hello" }],
        systemInstruction: "You are JARVIS.",
      }),
    /not configured/i
  );

  // Personal usage tracking does not touch Managed allowance
  recordPersonalRequestOutcome({
    uid: TEST_UID,
    success: true,
    inputChars: 100,
    outputChars: 200,
  });
  assert.equal(getPersonalUsageSnapshot(TEST_UID).totalRequests, 1);
  assert.equal(getManagedUsageSnapshot(TEST_UID).totalRequests, 0);

  // Mode persistence roundtrip
  saveAiExecutionMode(TEST_UID, "managed");
  assert.equal(getAiExecutionMode(TEST_UID), "managed");
  saveAiExecutionMode(TEST_UID, "personal");
  assert.equal(getAiExecutionMode(TEST_UID), "personal");
});

test("getManagedPublicStatus never leaks keys, slot IDs, provider names, or model IDs", () => {
  const secretToken = "fake_super_secret_managed_key_xyz123";
  setManagedConfigOverridesForTests({
    providers: [
      {
        providerId: "openrouter",
        protocol: "openrouter",
        baseUrl: "https://openrouter.ai/api/v1",
        enabled: true,
        priority: 1,
        capabilities: { chat: true },
        keySlots: [
          {
            slotId: "slot_1",
            priority: 1,
            rawOrObfuscatedKey: secretToken,
            enabled: true,
          },
        ],
      },
    ],
  });

  const statusJson = JSON.stringify(getManagedPublicStatus(TEST_UID)).toLowerCase();
  assert.equal(statusJson.includes(secretToken.toLowerCase()), false);
  assert.equal(statusJson.includes("openrouter"), false);
  assert.equal(statusJson.includes("slot_1"), false);
  assert.equal(statusJson.includes("groq"), false);
  assert.equal(statusJson.includes("gemini"), false);
});

test("requestClassifier detects natural-language reasoning prompts automatically", () => {
  const res = classifyRequest({
    prompt: "Provide a step-by-step proof of the time complexity trade-offs for this algorithm.",
  });
  assert.equal(res.requiredCapability, "reasoning");

  const normal = classifyRequest({
    prompt: "Hi, what is the capital of Japan?",
  });
  assert.equal(normal.requiredCapability, "text_chat");
});

test("UI components enforce dual-mode separation without leaking managed internals", () => {
  const root = process.cwd();
  const managedPanel = fs.readFileSync(
    path.join(root, "src/components/settings/ManagedAiStatusPanel.tsx"),
    "utf8"
  );
  const apiHub = fs.readFileSync(
    path.join(root, "src/components/settings/ApiManagementHub.tsx"),
    "utf8"
  );
  const chatWorkspace = fs.readFileSync(
    path.join(root, "src/components/ChatWorkspace.tsx"),
    "utf8"
  );
  const appSource = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");

  // Managed status panel never imports raw config/secret readers or mentions provider names
  assert.doesNotMatch(managedPanel, /getManagedProviderConfigs/);
  assert.doesNotMatch(managedPanel, /getAllManagedSecretsForRedaction/);
  assert.doesNotMatch(managedPanel, /slot_1/);

  // ApiManagementHub clearly separates JARVIS AI and Personal AI tabs
  assert.match(apiHub, /JARVIS AI/);
  assert.match(apiHub, /Personal AI/);
  assert.match(apiHub, /ManagedAiStatusPanel/);

  // ChatWorkspace hides BYOK override selectors in managed mode and shows JARVIS
  assert.match(chatWorkspace, /isManagedMode\s*\?\s*"JARVIS"/);
  assert.match(chatWorkspace, /!isManagedMode && enabledTextInstances\.length > 0/);
  assert.match(
    chatWorkspace,
    /!isManagedMode && overrideInstanceId && isOverrideGateway && overrideModels\.length > 0/
  );

  // App.tsx anonymizes managed meta as JARVIS and keeps Personal model ID
  assert.match(appSource, /result\.executionMode === "managed"/);
  assert.match(appSource, /providerLabel: "JARVIS"/);
  assert.match(appSource, /JARVIS \(\$\{result\.modelId\}\)/);
});

test("Worker URL validation enforces HTTPS outside localhost and removes VITE_MANAGED_GROQ_KEY bundling", () => {
  setManagedConfigOverridesForTests({ workerUrl: "https://worker.example.test///" });
  assert.equal(getManagedWorkerUrl(), "https://worker.example.test");
  assert.equal(isManagedAiConfigured(), true);

  setManagedConfigOverridesForTests({ workerUrl: "http://worker.example.test" });
  assert.equal(getManagedWorkerUrl(), "");

  setManagedConfigOverridesForTests({ workerUrl: "http://127.0.0.1:8787/" });
  assert.equal(getManagedWorkerUrl(), "http://127.0.0.1:8787");

  setManagedConfigOverridesForTests({ workerUrl: "" });
  assert.equal(getManagedWorkerUrl(), "");

  const root = process.cwd();
  const managedConfigSource = fs.readFileSync(
    path.join(root, "src/services/managed/managedConfig.ts"),
    "utf8"
  );
  const managedAiSource = fs.readFileSync(
    path.join(root, "src/services/managed/managedAiService.ts"),
    "utf8"
  );
  const managedAiCodeOnly = managedAiSource
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(managedConfigSource, /buildSlotsFromEnv\(["']VITE_MANAGED_GROQ["']\)/);
  assert.doesNotMatch(managedConfigSource, /VITE_MANAGED_GROQ_KEY_/);
  assert.doesNotMatch(managedAiCodeOnly, /smartProviderFetch/);
  assert.doesNotMatch(managedAiCodeOnly, /\/api\/providers\/proxy/);
});

test("Worker-backed Managed AI sends Firebase ID token via apiFetch, discovers models dynamically, streams SSE, and bypasses smartProviderFetch", async () => {
  const workerBase = "https://jarvis-worker.example.test";
  const firebaseToken = "firebase_id_token_sample_12345";
  setManagedConfigOverridesForTests({
    workerUrl: workerBase,
    limits: { cooldownMs: 0 },
  });
  setApiClientTokenProviderForTests(async () => firebaseToken);

  let universalFetchCalled = false;
  setUniversalFetchForTests(async () => {
    universalFetchCalled = true;
    throw new Error("Worker requests must never use smartProviderFetch()");
  });

  const seenRequests: Array<{ url: string; method: string; auth: string; body: string }> = [];
  setApiClientFetchForTests(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method || "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const auth = headers.get("authorization") || "";
    const body = typeof init?.body === "string" ? init.body : "";
    seenRequests.push({ url, method, auth, body });

    assert.equal(url.includes("/api/providers/proxy"), false);
    assert.equal(body.includes("gsk_"), false);

    if (url === `${workerBase}/models` && method === "GET") {
      return makeModelsResponse(["dynamic-worker-model-a"]);
    }
    if (url === `${workerBase}/chat/completions` && method === "POST") {
      return makeOpenAiSse("dynamic-worker-model-a", "Streamed from Worker");
    }
    return new Response("Not found", { status: 404 });
  });

  const chunks: string[] = [];
  const res = await executeManagedTextCapability({
    uid: TEST_UID,
    threadId: "thr_worker_ok",
    capability: "chat",
    messages: [{ role: "user", content: "Hello from mobile" }],
    systemInstruction: "You are JARVIS.",
    onStreamText: (_acc, delta) => chunks.push(delta),
  });

  assert.equal(universalFetchCalled, false);
  assert.equal(res.reply, "Streamed from Worker");
  assert.equal(res.providerId, "jarvis_managed");
  assert.equal(res.providerLabel, "JARVIS");
  assert.equal(res.modelId, "");
  assert.deepEqual(chunks, ["Streamed from Worker"]);
  assert.equal(seenRequests.length, 2);
  assert.equal(seenRequests[0].url, `${workerBase}/models`);
  assert.equal(seenRequests[0].auth, `Bearer ${firebaseToken}`);
  assert.equal(seenRequests[1].url, `${workerBase}/chat/completions`);
  assert.equal(seenRequests[1].auth, `Bearer ${firebaseToken}`);
  const parsedBody = JSON.parse(seenRequests[1].body) as { model?: string; stream?: boolean };
  assert.equal(parsedBody.model, "dynamic-worker-model-a");
  assert.equal(parsedBody.stream, true);
});

test("Worker 401 and 403 errors never disable the shared managed backend", async () => {
  const workerBase = "https://jarvis-worker.example.test";
  setManagedConfigOverridesForTests({
    workerUrl: workerBase,
    limits: { cooldownMs: 0 },
  });
  setApiClientTokenProviderForTests(async () => "user_token_placeholder");

  let phase: "401" | "403" | "ok" = "401";
  setApiClientFetchForTests(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/models")) {
      return makeModelsResponse(["worker-live-model"]);
    }
    if (phase === "401") {
      return new Response(JSON.stringify({ error: "Token expired" }), { status: 401 });
    }
    if (phase === "403") {
      return new Response(JSON.stringify({ error: "Email not verified" }), { status: 403 });
    }
    return makeOpenAiSse("worker-live-model", "Recovered for next user");
  });

  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_401",
        capability: "chat",
        messages: [{ role: "user", content: "First" }],
        systemInstruction: "You are JARVIS.",
      }),
    /sign-in session expired/i
  );
  assert.notEqual(getManagedSlotStatusForTests("groq", "worker"), "invalid");

  phase = "403";
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_403",
        capability: "chat",
        messages: [{ role: "user", content: "Second" }],
        systemInstruction: "You are JARVIS.",
      }),
    /denied access/i
  );
  assert.notEqual(getManagedSlotStatusForTests("groq", "worker"), "forbidden");

  phase = "ok";
  const res = await executeManagedTextCapability({
    uid: TEST_UID,
    threadId: "thr_worker_recover",
    capability: "chat",
    messages: [{ role: "user", content: "Third" }],
    systemInstruction: "You are JARVIS.",
  });
  assert.equal(res.reply, "Recovered for next user");
});

test("Worker 404 refreshes /models once and reranks to newly discovered model", async () => {
  const workerBase = "https://jarvis-worker.example.test";
  setManagedConfigOverridesForTests({
    workerUrl: workerBase,
    limits: { cooldownMs: 0 },
  });
  setApiClientTokenProviderForTests(async () => "firebase_token_404");

  let modelsCalls = 0;
  const triedModels: string[] = [];
  setApiClientFetchForTests(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/models")) {
      modelsCalls += 1;
      return makeModelsResponse(
        modelsCalls === 1 ? ["retired-worker-v1"] : ["active-worker-v2"]
      );
    }
    if (url.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body || "{}"));
      triedModels.push(String(body.model));
      if (body.model === "retired-worker-v1") {
        return new Response(JSON.stringify({ error: { message: "Model removed" } }), { status: 404 });
      }
      return makeOpenAiSse("active-worker-v2", "Worker recovered after 404");
    }
    return new Response("{}", { status: 404 });
  });

  const res = await executeManagedTextCapability({
    uid: TEST_UID,
    threadId: "thr_worker_404",
    capability: "chat",
    messages: [{ role: "user", content: "Retry me" }],
    systemInstruction: "You are JARVIS.",
  });

  assert.equal(res.reply, "Worker recovered after 404");
  assert.equal(modelsCalls, 2);
  assert.deepEqual(triedModels, ["retired-worker-v1", "active-worker-v2"]);
});

test("Worker partial stream failure keeps partial output without duplicate replay", async () => {
  const workerBase = "https://jarvis-worker.example.test";
  setManagedConfigOverridesForTests({
    workerUrl: workerBase,
    limits: { cooldownMs: 0 },
  });
  setApiClientTokenProviderForTests(async () => "firebase_token_stream");

  let chatCalls = 0;
  setApiClientFetchForTests(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/models")) {
      return makeModelsResponse(["worker-stream-m1", "worker-stream-m2"]);
    }
    if (url.endsWith("/chat/completions")) {
      chatCalls += 1;
      const encoder = new TextEncoder();
      let pulled = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (pulled === 0) {
            pulled += 1;
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: "ws1",
                  model: "worker-stream-m1",
                  choices: [{ delta: { content: "Worker partial " } }],
                })}\n\n`
              )
            );
            return;
          }
          controller.error(new Error("Dropped mid-stream"));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return new Response("{}", { status: 404 });
  });

  const chunks: string[] = [];
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_partial",
        capability: "chat",
        messages: [{ role: "user", content: "Stream" }],
        systemInstruction: "You are JARVIS.",
        onStreamText: (_acc, delta) => chunks.push(delta),
      }),
    /interrupted/i
  );

  assert.equal(chatCalls, 1);
  assert.deepEqual(chunks, ["Worker partial "]);
});

test("Worker 429 honors Retry-After temporary cooldown without permanently disabling backend", async () => {
  const workerBase = "https://jarvis-worker.example.test";
  setManagedConfigOverridesForTests({
    workerUrl: workerBase,
    limits: { cooldownMs: 0 },
  });
  setApiClientTokenProviderForTests(async () => "firebase_token_429");

  let chatCalls = 0;
  setApiClientFetchForTests(async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/models")) {
      return makeModelsResponse(["worker-rate-model"]);
    }
    chatCalls += 1;
    return new Response(JSON.stringify({ error: { message: "Too many requests" } }), {
      status: 429,
      headers: { "Retry-After": "30" },
    });
  });

  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_429_a",
        capability: "chat",
        messages: [{ role: "user", content: "First" }],
        systemInstruction: "You are JARVIS.",
      }),
    /temporarily busy/i
  );
  assert.equal(chatCalls, 1);

  // During Retry-After cooldown, second request fails fast without hammering the Worker
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_429_b",
        capability: "chat",
        messages: [{ role: "user", content: "Second" }],
        systemInstruction: "You are JARVIS.",
      }),
    /temporarily unavailable/i
  );
  assert.equal(chatCalls, 1);
  assert.notEqual(getManagedSlotStatusForTests("groq", "worker"), "invalid");
  assert.notEqual(getManagedSlotStatusForTests("groq", "worker"), "forbidden");
});

test("Worker surfaces safe CORS/network, origin-403, and 503 diagnostics instead of generic fallback", async () => {
  const workerBase = "https://jarvis-worker.example.test";
  setManagedConfigOverridesForTests({
    workerUrl: workerBase,
    limits: { cooldownMs: 0 },
  });
  setApiClientTokenProviderForTests(async () => "firebase_token_diag");

  // 1. Browser CORS / network rejection on /models
  setApiClientFetchForTests(async () => {
    throw new TypeError("Failed to fetch");
  });
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_cors_net",
        capability: "chat",
        messages: [{ role: "user", content: "Hello" }],
        systemInstruction: "You are JARVIS.",
      }),
    /network or CORS blocked/i
  );

  // 2. Explicit 403 Origin not allowed is reported as an origin error, not email verification
  setApiClientFetchForTests(async () => {
    return new Response(
      JSON.stringify({ error: "Origin not allowed.", errorType: "auth" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  });
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_origin_403",
        capability: "chat",
        messages: [{ role: "user", content: "Hello" }],
        systemInstruction: "You are JARVIS.",
      }),
    /origin is not allowed/i
  );

  // 3. 503 preserves Worker error message and status without leaking secrets
  setApiClientFetchForTests(async () => {
    return new Response(
      JSON.stringify({
        error: "JARVIS AI is temporarily unavailable.",
        errorType: "other",
      }),
      { status: 503, headers: { "Content-Type": "application/json" } }
    );
  });
  await assert.rejects(
    () =>
      executeManagedTextCapability({
        uid: TEST_UID,
        threadId: "thr_worker_503",
        capability: "chat",
        messages: [{ role: "user", content: "Hello" }],
        systemInstruction: "You are JARVIS.",
      }),
    /HTTP 503/
  );
});
