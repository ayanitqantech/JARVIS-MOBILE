import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SETTINGS, UNIVERSAL_PROVIDER_TEMPLATES } from "../src/constants/jarvisDefaults";
import {
  OFFICIAL_PROVIDER_LINKS,
  PRIMARY_DIRECT_PROVIDERS,
  PRIMARY_GATEWAYS,
  getOfficialKeyUrl,
  isGatewayProviderType,
} from "../src/services/providers/officialKeyLinks";
import {
  discoverDirectGeminiModels,
  executeDirectGeminiChat,
} from "../src/services/providers/adapters/geminiDirectAdapter";
import { ProviderRequestError } from "../src/services/providers/types";
import {
  buildOrderedRoutingCandidates,
  classifyRoutingFailure,
  createSafeStreamGuard,
  isTargetEligibleNow,
  parseRetryAfterMs,
  recordDiagnosticEvent,
  recordTargetFailure,
  recordTargetSuccess,
  resetTargetCircuit,
  getDiagnosticEvents,
  clearDiagnosticEvents,
  DEFAULT_ROUTING_PREFERENCES,
} from "../src/services/routing/routingEngine";
import {
  clearAllDurableLocalData,
  deleteLocalConversation,
  enqueueSyncOperation,
  getDurableStorageStats,
  listLocalConversations,
  listLocalMessages,
  listPendingSyncOperations,
  upsertLocalConversation,
  upsertLocalMessage,
} from "../src/services/storage/sqliteStore";
import {
  getUiColorMode,
  resolveEffectiveTheme,
} from "../src/services/localAccountStore";
import type { UniversalProviderInstance } from "../src/types/jarvis";

function makeInstance(
  overrides: Partial<UniversalProviderInstance> & {
    instanceId: string;
    providerType: UniversalProviderInstance["providerType"];
  }
): UniversalProviderInstance {
  return {
    displayName: overrides.instanceId,
    builtIn: true,
    enabled: true,
    protocol: "openai_chat",
    baseUrl: "https://api.example.com/v1",
    requiresApiKey: true,
    serverManaged: false,
    activeSlotId: "primary",
    discoveredModels: [],
    lastModelRefreshMs: null,
    keySlots: [
      {
        slotId: "primary",
        label: "Primary",
        enabled: true,
        hasKey: true,
        maskedKey: "sk-***",
        storageMode: "session_memory",
        priority: 1,
      },
    ],
    capabilities: {
      chat: true,
      reasoning: true,
      vision: false,
      image_generation: false,
      stt: false,
      tts: false,
      video: false,
      embeddings: false,
      document_analysis: false,
      streaming: true,
    },
    connectionStatus: "configured",
    lastStatusMessage: "",
    createdAtMs: 0,
    updatedAtMs: 0,
    ...overrides,
  };
}

test("official provider key links are verified HTTPS URLs without unofficial portals", () => {
  const checked = [...PRIMARY_DIRECT_PROVIDERS, ...PRIMARY_GATEWAYS].filter(
    (id) => id !== "openai_compatible"
  );
  for (const id of checked) {
    const entry = OFFICIAL_PROVIDER_LINKS[id];
    assert.ok(entry, `Missing official key link entry for ${id}`);
    assert.equal(
      entry.officialKeyUrl.startsWith("https://"),
      true,
      `Expected HTTPS URL for ${id}`
    );
    assert.equal(entry.officialKeyUrl.includes("http://"), false);
  }
  assert.equal(
    getOfficialKeyUrl("gemini"),
    "https://aistudio.google.com/app/apikey"
  );
  assert.equal(getOfficialKeyUrl("openrouter"), "https://openrouter.ai/keys");
  assert.equal(
    getOfficialKeyUrl("openai_compatible", "https://my-gateway.example.com/keys"),
    "https://my-gateway.example.com/keys"
  );
  assert.equal(
    getOfficialKeyUrl("openai_compatible", "http://insecure.example.com/keys"),
    ""
  );
});

test("direct providers and AI gateways are strictly separated", () => {
  for (const direct of PRIMARY_DIRECT_PROVIDERS) {
    assert.equal(
      isGatewayProviderType(direct),
      false,
      `${direct} must NOT be classified as a gateway`
    );
  }
  for (const gw of PRIMARY_GATEWAYS) {
    assert.equal(
      isGatewayProviderType(gw),
      true,
      `${gw} MUST be classified as a gateway`
    );
  }
  assert.equal(isGatewayProviderType("openai_compatible"), true);
});

test("Gemini template defaults to direct BYOK with no server-managed masking", () => {
  const geminiTpl = UNIVERSAL_PROVIDER_TEMPLATES.gemini;
  assert.equal(geminiTpl.serverManaged, false);
  assert.equal(geminiTpl.requiresApiKey, true);
  assert.equal(geminiTpl.defaultProtocol, "gemini_direct");
  assert.equal(
    geminiTpl.defaultBaseUrl,
    "https://generativelanguage.googleapis.com/v1beta"
  );
});

test("direct Gemini BYOK adapter rejects missing API key with 401 and never uses /api/gemini", async () => {
  await assert.rejects(
    () => discoverDirectGeminiModels({ apiKey: "" }),
    (err: unknown) => {
      assert.ok(err instanceof ProviderRequestError);
      return err.statusCode === 401;
    }
  );
  await assert.rejects(
    () =>
      executeDirectGeminiChat({
        apiKey: "   ",
        modelId: "gemini-2.5-flash",
        messages: [{ role: "user", content: "Hello" }],
        systemInstruction: "",
      }),
    (err: unknown) => {
      assert.ok(err instanceof ProviderRequestError);
      return err.statusCode === 401;
    }
  );

  // Verify direct Google AI Studio endpoint & x-goog-api-key header via stubbed fetch
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedKeyHeader: string | null = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedKeyHeader = headers.get("x-goog-api-key");
    return new Response(
      JSON.stringify({
        models: [
          {
            name: "models/gemini-2.5-flash",
            displayName: "Gemini 2.5 Flash",
            supportedGenerationMethods: ["generateContent"],
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    const models = await discoverDirectGeminiModels({ apiKey: "AIzaTestKey123" });
    assert.equal(
      capturedUrl.startsWith(
        "https://generativelanguage.googleapis.com/v1beta/models"
      ),
      true
    );
    assert.equal(capturedUrl.includes("/api/gemini"), false);
    assert.equal(capturedKeyHeader, "AIzaTestKey123");
    assert.equal(models.length, 1);
    assert.equal(models[0].id, "gemini-2.5-flash");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("routing failure classifier handles all HTTP status codes and abort/timeout errors", () => {
  assert.equal(
    classifyRoutingFailure(
      new ProviderRequestError("Unauthorized", { errorType: "auth", statusCode: 401 })
    ).category,
    "invalid_credentials"
  );
  assert.equal(
    classifyRoutingFailure(
      new ProviderRequestError("Forbidden", { errorType: "auth", statusCode: 403 })
    ).category,
    "forbidden"
  );

  const rl = classifyRoutingFailure(
    new ProviderRequestError("Too many requests", {
      errorType: "quota",
      statusCode: 429,
      retryAfterHeader: "12",
    })
  );
  assert.equal(rl.category, "rate_limited");
  assert.equal(rl.retryAfterMs, 12_000);
  assert.equal(parseRetryAfterMs("5"), 5_000);

  const badReq = classifyRoutingFailure(
    new ProviderRequestError("Invalid parameter", {
      errorType: "unsupported",
      statusCode: 400,
    })
  );
  assert.equal(badReq.category, "bad_request");
  assert.equal(badReq.shouldFailoverTarget, false);

  assert.equal(
    classifyRoutingFailure(
      new ProviderRequestError("Not found", {
        errorType: "model",
        statusCode: 404,
      })
    ).category,
    "model_unavailable"
  );
  assert.equal(
    classifyRoutingFailure(
      new ProviderRequestError("Bad gateway", { errorType: "other", statusCode: 502 })
    ).category,
    "server_error"
  );
  assert.equal(
    classifyRoutingFailure(
      new ProviderRequestError("Timed out", { errorType: "network" })
    ).category,
    "timeout"
  );
  assert.equal(
    classifyRoutingFailure(
      new ProviderRequestError("Offline", { errorType: "network" })
    ).category,
    "network"
  );

  const abortErr = new Error("Aborted");
  abortErr.name = "AbortError";
  assert.equal(classifyRoutingFailure(abortErr).category, "cancelled");
});

test("circuit breaker transitions closed -> open -> half_open -> closed", () => {
  const uid = "test_cb_user";
  const targetId = "openrouter";
  resetTargetCircuit(uid, targetId);

  assert.equal(isTargetEligibleNow(uid, targetId).state, "closed");
  assert.equal(isTargetEligibleNow(uid, targetId).eligible, true);

  const serverFail = classifyRoutingFailure(
    new ProviderRequestError("503", { errorType: "other", statusCode: 503 })
  );

  // 1st failure stays closed
  recordTargetFailure({
    uid,
    targetId,
    label: "OpenRouter",
    category: "gateway",
    failure: serverFail,
  });
  assert.equal(isTargetEligibleNow(uid, targetId).state, "closed");

  // 2nd consecutive failure trips breaker to open
  recordTargetFailure({
    uid,
    targetId,
    label: "OpenRouter",
    category: "gateway",
    failure: serverFail,
  });
  const openCheck = isTargetEligibleNow(uid, targetId);
  assert.equal(openCheck.state, "open");
  assert.equal(openCheck.eligible, false);

  // After cooldown passes, transitions to half_open probe
  const futureCheck = isTargetEligibleNow(uid, targetId, Date.now() + 60_000);
  assert.equal(futureCheck.state, "half_open");
  assert.equal(futureCheck.eligible, true);

  // Successful probe closes circuit breaker
  recordTargetSuccess({
    uid,
    targetId,
    label: "OpenRouter",
    category: "gateway",
    latencyMs: 180,
  });
  const closedAgain = isTargetEligibleNow(uid, targetId);
  assert.equal(closedAgain.state, "closed");
  assert.equal(closedAgain.eligible, true);
});

test("stream guard prevents duplicate output once a partial chunk was emitted", () => {
  const received: string[] = [];
  const guard = createSafeStreamGuard((acc) => received.push(acc));
  assert.equal(guard.hasEmittedAnyChunk(), false);

  guard.wrappedCallback?.("Hello ", "Hello ");
  assert.equal(guard.hasEmittedAnyChunk(), true);
  assert.equal(guard.getEmittedText(), "Hello ");
  assert.deepEqual(received, ["Hello "]);
});

test("routing candidate ordering honors default gateway, priority order, and Groq auto-fallback", () => {
  const uid = "test_order_user";
  resetTargetCircuit(uid);

  const instances: UniversalProviderInstance[] = [
    makeInstance({ instanceId: "gemini", providerType: "gemini" }),
    makeInstance({ instanceId: "groq", providerType: "groq" }),
    makeInstance({ instanceId: "openrouter", providerType: "openrouter" }),
    makeInstance({ instanceId: "kilo_gateway", providerType: "kilo_gateway" }),
  ];

  const ordered = buildOrderedRoutingCandidates({
    uid,
    instances,
    prefs: {
      ...DEFAULT_ROUTING_PREFERENCES,
      defaultGatewayId: "kilo_gateway",
      gatewayPriorityOrder: ["kilo_gateway", "openrouter"],
      directProviderFallbackOrder: ["groq", "gemini"],
      groqAutoFallbackEnabled: true,
    },
    filterEligible: () => true,
  });

  assert.deepEqual(
    ordered.map((i) => i.instanceId),
    ["kilo_gateway", "openrouter", "groq", "gemini"]
  );

  // Disabling Groq auto-fallback excludes groq from fallback pool
  const withoutGroq = buildOrderedRoutingCandidates({
    uid,
    instances,
    prefs: {
      ...DEFAULT_ROUTING_PREFERENCES,
      defaultGatewayId: "openrouter",
      gatewayPriorityOrder: ["openrouter", "kilo_gateway"],
      directProviderFallbackOrder: ["groq", "gemini"],
      groqAutoFallbackEnabled: false,
    },
    filterEligible: () => true,
  });

  assert.deepEqual(
    withoutGroq.map((i) => i.instanceId),
    ["openrouter", "kilo_gateway", "gemini"]
  );
});

test("diagnostic events sanitize potential secret strings", () => {
  const uid = "test_diag_user";
  clearDiagnosticEvents(uid);
  recordDiagnosticEvent(uid, {
    targetId: "openai",
    targetLabel: "OpenAI",
    modelId: "gpt-4o-mini",
    capability: "chat",
    outcome: "error",
    latencyMs: 120,
    message: "Auth failed with key sk-1234567890abcdefghijklmnop",
  });
  const events = getDiagnosticEvents(uid);
  assert.equal(events.length, 1);
  assert.equal(events[0].message.includes("sk-1234567890abcdefghijklmnop"), false);
});

test("Light Mode is the default theme and system mode resolves cleanly", () => {
  assert.equal(DEFAULT_SETTINGS.appearanceTheme, "light");
  assert.equal(DEFAULT_SETTINGS.accentColor, "indigo");
  assert.equal(getUiColorMode("fresh_unseen_uid"), "light");
  assert.equal(resolveEffectiveTheme("light"), "light");
  assert.equal(resolveEffectiveTheme("dark"), "dark");
  const resolvedSystem = resolveEffectiveTheme("system");
  assert.ok(resolvedSystem === "light" || resolvedSystem === "dark");
});

test("durable local store CRUD works via fallback backend and isolates by UID", async () => {
  const uidA = "sqlite_test_a";
  const uidB = "sqlite_test_b";
  await clearAllDurableLocalData(uidA);
  await clearAllDurableLocalData(uidB);

  await upsertLocalConversation(uidA, {
    id: "thread_1",
    title: "Architecture Chat",
    updatedAtMs: 1000,
  });
  await upsertLocalMessage(uidA, "thread_1", {
    id: "msg_1",
    role: "user",
    content: "Explain intelligent failover",
    timestamp: "10:00",
  });
  await enqueueSyncOperation({
    uid: uidA,
    entityType: "thread",
    entityId: "thread_1",
    operation: "upsert",
    payloadJson: JSON.stringify({ title: "Architecture Chat" }),
  });

  const listA = await listLocalConversations(uidA);
  const listB = await listLocalConversations(uidB);
  assert.equal(listA.length, 1);
  assert.equal(listA[0].title, "Architecture Chat");
  assert.equal(listB.length, 0);

  const msgs = await listLocalMessages(uidA, "thread_1");
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].content, "Explain intelligent failover");

  const pending = await listPendingSyncOperations(uidA);
  assert.equal(pending.length, 1);

  const stats = await getDurableStorageStats(uidA);
  assert.equal(stats.threadsCount, 1);
  assert.equal(stats.messagesCount, 1);
  assert.equal(stats.pendingSyncCount, 1);

  await deleteLocalConversation(uidA, "thread_1");
  assert.equal((await listLocalConversations(uidA)).length, 0);
  await clearAllDurableLocalData(uidA);
});
