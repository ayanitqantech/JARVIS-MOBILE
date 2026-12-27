import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  DEFAULT_CAPABILITY_DEFAULTS,
  DEFAULT_SETTINGS,
} from "../src/constants/jarvisDefaults";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import { wipeUidAccountData } from "../src/services/localAccountStore";
import { executeNeuralRequest } from "../src/services/neural/neuralController";
import { setUniversalFetchForTests } from "../src/services/providers/universalHttp";
import {
  createUniversalProviderInstance,
  ensureUniversalProvidersInitialized,
  executeUniversalTextCapability,
  saveProviderKeySlot,
  setCapabilityDefaultBinding,
  testUniversalProviderInstance,
  updateUniversalProviderInstance,
} from "../src/services/providers/universalProviderService";
import { getQuotaSlotState, recordSlotFailure } from "../src/services/quotaManager";
import {
  clearUidSessionSecrets,
  getUniversalSlotKey,
  setLocalApiKey,
} from "../src/services/secureKeyStorage";

function ensureWindowAndLocalStorage(): void {
  const store = new Map<string, string>();
  const storageLike = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? (store.get(k) as string) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, v);
    },
  };
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: storageLike,
    location: { origin: "https://jarvis.mobile.test" },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
}

function makeOpenAiSseResponse(model: string, text: string): Response {
  const encoder = new TextEncoder();
  const payload = JSON.stringify({
    id: "chatcmpl-test",
    model,
    choices: [{ delta: { content: text } }],
  });
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("Critical Chat Provider Routing & Credential Resolution", () => {
  const UID = "uid_chat_routing_test_1";

  beforeEach(() => {
    ensureWindowAndLocalStorage();
    setApiClientTokenProviderForTests(async () => "firebase-test-id-token");
    setApiClientFetchForTests(null);
    setUniversalFetchForTests(null);
    clearUidSessionSecrets(UID);
    wipeUidAccountData(UID);
  });

  afterEach(() => {
    setApiClientFetchForTests(null);
    setUniversalFetchForTests(null);
    setApiClientTokenProviderForTests(null);
    clearUidSessionSecrets(UID);
    wipeUidAccountData(UID);
  });

  it("defaults chat and reasoning allowFallback to false so ordinary provider failures do not silently switch providers", () => {
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.chat.allowFallback, false);
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.reasoning.allowFallback, false);
  });

  it("migrates a legacy Gemini BYOK key into the canonical Universal Provider slot", async () => {
    const legacyKey = "AIzaLegacyGeminiMigrationTest001";
    await setLocalApiKey(UID, "gemini", legacyKey);

    await ensureUniversalProvidersInitialized(UID);

    assert.equal(
      await getUniversalSlotKey(UID, "gemini", "primary"),
      legacyKey
    );
  });

  it("routes around an unconfigured default Gemini provider to an already-configured Personal BYOK provider", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      label: "Primary Groq",
      apiKey: "gsk_byok_missing_gemini_test_001",
    });

    let geminiCalled = false;
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("generativelanguage.googleapis.com")) {
        geminiCalled = true;
      }
      return previousFetch(input, init);
    }) as typeof fetch;

    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.groq.com/openai/v1/models") {
        return new Response(
          JSON.stringify({ data: [{ id: "llama-3.3-70b-versatile" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        return makeOpenAiSseResponse("llama-3.3-70b-versatile", "Groq BYOK selected.");
      }
      return new Response("{}", { status: 404 });
    });

    try {
      const result = await executeUniversalTextCapability({
        uid: UID,
        capability: "chat",
        messages: [{ role: "user", content: "Test configured BYOK routing" }],
        systemInstruction: "Be concise.",
      });

      assert.equal(result.instanceId, "groq");
      assert.equal(result.reply, "Groq BYOK selected.");
      assert.equal(result.fallbackUsed, true);
      assert.equal(geminiCalled, false);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  it("does not call Gemini or any provider when no Personal BYOK credential is configured", async () => {
    await ensureUniversalProvidersInitialized(UID);
    let providerCalled = false;
    const previousFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      providerCalled = true;
      return previousFetch(input, init);
    }) as typeof fetch;
    setUniversalFetchForTests(async () => {
      providerCalled = true;
      return new Response("{}", { status: 404 });
    });

    try {
      await assert.rejects(
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          messages: [{ role: "user", content: "Test missing BYOK credentials" }],
          systemInstruction: "Be concise.",
        }),
        /No configured Personal AI provider is available/
      );
      assert.equal(providerCalled, false);
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

  it("routes OpenRouter and Groq chat overrides strictly to their endpoints with compatible models and never leaks Gemini model IDs", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "openrouter", {
      slotId: "primary",
      label: "Main OpenRouter",
      apiKey: "sk-or-v1-routing-secret-001",
    });
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      label: "Main Groq",
      apiKey: "gsk_routing_secret_002",
    });

    const requests: Array<{
      url: string;
      auth: string;
      referer?: string;
      xTitle?: string;
      model?: string;
    }> = [];
    let geminiCalled = false;

    setApiClientFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/gemini")) {
        geminiCalled = true;
      }
      return new Response(JSON.stringify({ reply: "Gemini response" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = (init?.headers || {}) as Record<string, string>;
      const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
      requests.push({
        url,
        auth: headers.Authorization || headers.authorization || "",
        referer: headers["HTTP-Referer"],
        xTitle: headers["X-Title"],
        model: body.model,
      });

      if (url === "https://openrouter.ai/api/v1/chat/completions") {
        return makeOpenAiSseResponse(body.model || "openrouter/free", "Hello from OpenRouter.");
      }
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        return makeOpenAiSseResponse(body.model || "llama-3.3-70b-versatile", "Hello from Groq.");
      }
      return new Response("{}", { status: 404 });
    });

    // 1. Default is Gemini, user overrides Chat -> OpenRouter (Auto model)
    const orRes = await executeUniversalTextCapability({
      uid: UID,
      capability: "chat",
      overrideInstanceId: "openrouter",
      overrideModelId: "",
      messages: [{ role: "user", content: "Ping OpenRouter" }],
      systemInstruction: "Be concise.",
    });
    assert.equal(orRes.instanceId, "openrouter");
    assert.equal(orRes.reply, "Hello from OpenRouter.");
    assert.equal(orRes.modelId, "openrouter/free");
    assert.equal(geminiCalled, false);

    // 2. Switch Chat -> Groq (Auto model) with Reasoning ON (still must NOT send gemini-2.5-pro!)
    const groqRes = await executeUniversalTextCapability({
      uid: UID,
      capability: "reasoning",
      overrideInstanceId: "groq",
      overrideModelId: "",
      messages: [{ role: "user", content: "Reason via Groq" }],
      systemInstruction: "Be concise.",
    });
    assert.equal(groqRes.instanceId, "groq");
    assert.equal(groqRes.reply, "Hello from Groq.");
    assert.notEqual(groqRes.modelId, "gemini-2.5-pro");
    assert.notEqual(groqRes.modelId, "gemini-2.5-flash");
    assert.equal(geminiCalled, false);

    // 3. Switch back to OpenRouter and verify all keys remain intact
    const orRes2 = await executeUniversalTextCapability({
      uid: UID,
      capability: "chat",
      overrideInstanceId: "openrouter",
      messages: [{ role: "user", content: "Second OpenRouter turn" }],
      systemInstruction: "Be concise.",
    });
    assert.equal(orRes2.instanceId, "openrouter");
    assert.equal(geminiCalled, false);

    assert.equal(requests.length, 3);
    assert.equal(requests[0].url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(requests[0].auth, "Bearer sk-or-v1-routing-secret-001");
    assert.ok(requests[0].referer);
    assert.equal(requests[0].xTitle, "JARVIS Mobile");
    assert.equal(requests[0].model, "openrouter/free");

    assert.equal(requests[1].url, "https://api.groq.com/openai/v1/chat/completions");
    assert.equal(requests[1].auth, "Bearer gsk_routing_secret_002");
    assert.equal(requests[1].model, "llama-3.3-70b-versatile");

    assert.equal(await getUniversalSlotKey(UID, "openrouter", "primary"), "sk-or-v1-routing-secret-001");
    assert.equal(await getUniversalSlotKey(UID, "groq", "primary"), "gsk_routing_secret_002");

    // 4. Switching back to Default routes to Gemini (Direct BYOK)
    await saveProviderKeySlot(UID, "gemini", {
      slotId: "primary",
      label: "Gemini Test Key",
      apiKey: "AIzaSyRoutingTestKey003",
    });
    const prevGlobalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("generativelanguage.googleapis.com")) {
        geminiCalled = true;
        return new Response(
          'data: {"candidates":[{"content":{"parts":[{"text":"Hello from direct Gemini."}]}}]}\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    try {
      const gemRes = await executeUniversalTextCapability({
        uid: UID,
        capability: "chat",
        messages: [{ role: "user", content: "Back to Gemini default" }],
        systemInstruction: "Be concise.",
      });
      assert.equal(gemRes.instanceId, "gemini");
      assert.equal(geminiCalled, true);
    } finally {
      globalThis.fetch = prevGlobalFetch;
    }
  });

  it("never falls back silently to Gemini when Groq or OpenRouter fails (401/429/500) and reports exact provider errors", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      label: "Groq Key",
      apiKey: "gsk_test_fail_case_001",
    });
    await saveProviderKeySlot(UID, "openrouter", {
      slotId: "primary",
      label: "OpenRouter Key",
      apiKey: "sk-or-v1-test-fail-002",
    });

    // Configure Groq as Chat default using default allowFallback=false
    await setCapabilityDefaultBinding(UID, "chat", {
      providerInstanceId: "groq",
      modelId: "llama-3.3-70b-versatile",
      allowFallback: false,
    });

    let geminiCalled = false;
    setApiClientFetchForTests(async () => {
      geminiCalled = true;
      return new Response(JSON.stringify({ reply: "Should not run" }), { status: 200 });
    });

    setUniversalFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.groq.com")) {
        return new Response(
          JSON.stringify({ error: { message: "Groq service overloaded" } }),
          { status: 500, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("openrouter.ai")) {
        return new Response(
          JSON.stringify({ error: { message: "Invalid OpenRouter token" } }),
          { status: 401, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    });

    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          messages: [{ role: "user", content: "hello" }],
          systemInstruction: "Short.",
        }),
      /Groq/i
    );
    assert.equal(geminiCalled, false);

    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          overrideInstanceId: "openrouter",
          messages: [{ role: "user", content: "hello" }],
          systemInstruction: "Short.",
        }),
      /OpenRouter|Invalid OpenRouter token/i
    );
    assert.equal(geminiCalled, false);
  });

  it("distinguishes missing keys, disabled slots, active cooldowns, and recovers cleanly from stale needsAttention locks", async () => {
    await ensureUniversalProvidersInitialized(UID);

    // 1. Missing key message clearly says missing (not "missing or needs attention")
    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          overrideInstanceId: "openrouter",
          messages: [{ role: "user", content: "hello" }],
          systemInstruction: "Short.",
        }),
      /OpenRouter API key is missing/i
    );

    // 2. Save key then disable slot -> explicitly tells user slots are disabled
    await saveProviderKeySlot(UID, "openrouter", {
      slotId: "primary",
      label: "Primary",
      apiKey: "sk-or-v1-disabled-test-123",
      enabled: false,
    });
    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          overrideInstanceId: "openrouter",
          messages: [{ role: "user", content: "hello" }],
          systemInstruction: "Short.",
        }),
      /currently disabled/i
    );

    // 3. Re-enable slot without re-typing key -> resets stale attention and succeeds
    await saveProviderKeySlot(UID, "openrouter", {
      slotId: "primary",
      enabled: true,
      makePrimary: true,
    });

    // Simulate a stale auth_required lock in quota_states on this single enabled slot
    recordSlotFailure(UID, "uprov:openrouter:primary", {
      errorType: "auth",
      message: "Transient 401 from earlier test",
    });
    assert.equal(
      getQuotaSlotState(UID, "uprov:openrouter:primary", { hasApiKey: true, enabled: true })
        .availability,
      "auth_required"
    );

    setUniversalFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://openrouter.ai/api/v1/chat/completions") {
        return makeOpenAiSseResponse("openrouter/free", "Recovered after stale attention!");
      }
      return new Response("{}", { status: 404 });
    });

    const recovered = await executeUniversalTextCapability({
      uid: UID,
      capability: "chat",
      overrideInstanceId: "openrouter",
      messages: [{ role: "user", content: "Recover test" }],
      systemInstruction: "Short.",
    });
    assert.equal(recovered.reply, "Recovered after stale attention!");
    assert.equal(
      getQuotaSlotState(UID, "uprov:openrouter:primary", { hasApiKey: true, enabled: true })
        .availability,
      "ready"
    );

    // 4. Rate-limit cooldown reports cooldown error (429), NEVER "API key is missing"
    recordSlotFailure(UID, "uprov:openrouter:primary", {
      errorType: "quota",
      message: "Rate limit hit",
      retryAfterHeader: "30",
    });
    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          overrideInstanceId: "openrouter",
          messages: [{ role: "user", content: "During cooldown" }],
          systemInstruction: "Short.",
        }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : "";
        assert.match(msg, /rate-limited|cooldown/i);
        assert.doesNotMatch(msg, /API key is missing/i);
        return true;
      }
    );

    // 5. Updating instance endpoint or OpenRouter invalid auth/key resets stale error state appropriately
    await updateUniversalProviderInstance(UID, "openrouter", {
      baseUrl: "https://openrouter.ai/api/v1",
    });
    assert.equal(
      getQuotaSlotState(UID, "uprov:openrouter:primary", { hasApiKey: true, enabled: true })
        .availability,
      "ready"
    );
  });

  it("validates chat model compatibility and recovers legacy mirror credentials for duplicate/custom instances", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await setLocalApiKey(UID, "groq", "gsk_legacy_mirror_key_999");

    // Create a second custom Groq instance with no direct key in its primary slot;
    // defensive legacy mirror lookup should still find the saved legacy Groq key if none on instance,
    // AND wait — test explicit primary OpenRouter + Groq model validation first
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      apiKey: "gsk_primary_groq_valid_888",
    });
    await saveProviderKeySlot(UID, "openrouter", {
      slotId: "primary",
      apiKey: "sk-or-v1-valid-openrouter-777",
    });
    await saveProviderKeySlot(UID, "elevenlabs", {
      slotId: "primary",
      apiKey: "el_tts_only_666",
    });

    let networkCalls = 0;
    setUniversalFetchForTests(async () => {
      networkCalls += 1;
      return new Response("{}", { status: 500 });
    });

    // 1. ElevenLabs is TTS-only and must fail validation before hitting network
    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          overrideInstanceId: "elevenlabs",
          messages: [{ role: "user", content: "Hello" }],
          systemInstruction: "Short.",
        }),
      /does not support chat/i
    );

    // 2. Non-chat model passed explicitly to an AI Gateway fails cleanly before network
    await saveProviderKeySlot(UID, "openrouter", {
      slotId: "primary",
      apiKey: "sk-or-v1-compat-test-key",
    });
    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          overrideInstanceId: "openrouter",
          overrideModelId: "whisper-large-v3-turbo",
          messages: [{ role: "user", content: "Hello" }],
          systemInstruction: "Short.",
        }),
      /not compatible with chat/i
    );

    // 3. Cross-provider Gemini model explicitly passed to OpenRouter fails before network
    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          overrideInstanceId: "openrouter",
          overrideModelId: "gemini-2.5-flash",
          messages: [{ role: "user", content: "Hello" }],
          systemInstruction: "Short.",
        }),
      /belongs to another provider/i
    );
    assert.equal(networkCalls, 0);

    // 4. OpenRouter invalid key during Test Connection (/models 200 public + /auth/key 401) marks failed test accurately
    setUniversalFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://openrouter.ai/api/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "openrouter/free", name: "Free" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://openrouter.ai/api/v1/credits" || url === "https://openrouter.ai/api/v1/auth/key") {
        return new Response(JSON.stringify({ error: { message: "Invalid OpenRouter API key" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404 });
    });
    const badOrTest = await testUniversalProviderInstance(UID, "openrouter");
    assert.equal(badOrTest.ok, false);
    assert.match(badOrTest.message, /401|Invalid/i);

    // Custom Groq endpoint inherits canonical/legacy Groq mirror key when created without initialApiKey
    const customGroq = await createUniversalProviderInstance(UID, {
      providerType: "groq",
      displayName: "Groq Custom Gateway",
      baseUrl: "https://groq-proxy.example.com/openai/v1",
    });
    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://groq-proxy.example.com/openai/v1/chat/completions") {
        const headers = (init?.headers || {}) as Record<string, string>;
        assert.equal(headers.Authorization, "Bearer gsk_primary_groq_valid_888");
        return makeOpenAiSseResponse("llama-3.3-70b-versatile", "Custom Groq endpoint worked.");
      }
      return new Response("{}", { status: 404 });
    });
    const customGroqRes = await executeUniversalTextCapability({
      uid: UID,
      capability: "chat",
      overrideInstanceId: customGroq.instanceId,
      messages: [{ role: "user", content: "hi" }],
      systemInstruction: "Short.",
    });
    assert.equal(customGroqRes.reply, "Custom Groq endpoint worked.");
  });

  it("routes end-to-end executeNeuralRequest through selected OpenRouter and Groq overrides cleanly", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "openrouter", {
      slotId: "primary",
      apiKey: "sk-or-v1-neural-e2e-111",
    });
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      apiKey: "gsk_neural_e2e_222",
    });

    const seenModels: string[] = [];
    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
      if (body.model) seenModels.push(`${url}::${body.model}`);
      if (url === "https://openrouter.ai/api/v1/chat/completions") {
        return makeOpenAiSseResponse(body.model || "openrouter/free", "Neural OpenRouter OK.");
      }
      if (url === "https://api.groq.com/openai/v1/chat/completions") {
        return makeOpenAiSseResponse(body.model || "llama-3.3-70b-versatile", "Neural Groq OK.");
      }
      return new Response("{}", { status: 404 });
    });

    const resOr = await executeNeuralRequest({
      uid: UID,
      threadId: "thr_routing_e2e",
      executionMode: "personal",
      messages: [
        { id: "u1", role: "user", content: "Explain event loop briefly.", timestamp: "10:00" },
      ],
      settings: { ...DEFAULT_SETTINGS, saveChatHistory: false },
      overrideProviderInstanceId: "openrouter",
    });
    assert.equal(resOr.providerId, "openrouter");
    assert.equal(resOr.reply, "Neural OpenRouter OK.");
    assert.equal(resOr.fallbackUsed, false);

    const resGroqReasoning = await executeNeuralRequest({
      uid: UID,
      threadId: "thr_routing_e2e",
      executionMode: "personal",
      messages: [
        { id: "u2", role: "user", content: "Compare Mutex vs Semaphore.", timestamp: "10:01" },
      ],
      settings: { ...DEFAULT_SETTINGS, saveChatHistory: false },
      reasoningMode: true,
      overrideProviderInstanceId: "groq",
    });
    assert.equal(resGroqReasoning.providerId, "groq");
    assert.equal(resGroqReasoning.reply, "Neural Groq OK.");
    assert.equal(resGroqReasoning.fallbackUsed, false);

    assert.deepEqual(seenModels, [
      "https://openrouter.ai/api/v1/chat/completions::openrouter/free",
      "https://api.groq.com/openai/v1/chat/completions::llama-3.3-70b-versatile",
    ]);
  });
});
