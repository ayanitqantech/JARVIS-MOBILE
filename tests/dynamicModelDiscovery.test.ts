import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_CAPABILITY_DEFAULTS } from "../src/constants/jarvisDefaults";
import {
  getStoredModelCatalogs,
  recordModelCatalogRefreshError,
  saveStoredModelCatalogForInstance,
} from "../src/services/localAccountStore";
import { executeAnthropicMessages } from "../src/services/providers/adapters/anthropicAdapter";
import { synthesizeElevenLabsTts } from "../src/services/providers/adapters/elevenLabsAdapter";
import { generateOpenRouterImage } from "../src/services/providers/adapters/openRouterAdapter";
import { executeCloudflareWorkersChat } from "../src/services/providers/adapters/pollinationsHfCustomAdapter";
import { setUniversalFetchForTests } from "../src/services/providers/universalHttp";
import {
  getMergedModelsForInstance,
  getModelCatalogCacheStatus,
  selectDefaultModelForCapability,
} from "../src/services/providers/universalModelRegistry";
import {
  ensureUniversalProvidersInitialized,
  executeUniversalTextCapability,
  saveProviderKeySlot,
} from "../src/services/providers/universalProviderService";
import {
  ALL_CENTRAL_CAPABILITIES,
  getModelCapabilityMatrix,
  getProviderDiscoveryStrategy,
  isCapabilityVerifiedForModel,
} from "../src/services/routing/capabilityRegistry";
import {
  computeCredentialFingerprint,
  diffModelCatalogs,
  estimateRequiredContextTokens,
  getLastRuntimeSelection,
  isAutoModelSelection,
  isModelEligibleNow,
  modelSupportsCapability,
  rankAndSelectModelsForRequest,
  recordLastRuntimeSelection,
  recordModelFailure,
  recordModelSuccess,
  resetModelHealth,
} from "../src/services/routing/dynamicModelRouter";
import type {
  UniversalModelRecord,
  UniversalProviderInstance,
} from "../src/types/jarvis";

function makeInstance(overrides?: Partial<UniversalProviderInstance>): UniversalProviderInstance {
  return {
    instanceId: "test_gw",
    providerType: "openrouter",
    displayName: "Test Gateway",
    enabled: true,
    protocol: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    requiresApiKey: true,
    capabilities: {
      chat: true,
      reasoning: true,
      image_generation: true,
      vision: true,
      stt: false,
      tts: false,
      video: false,
      embeddings: false,
      document_analysis: true,
      streaming: true,
    },
    keySlots: [
      {
        slotId: "primary",
        label: "Primary",
        enabled: true,
        priority: 1,
        hasKey: true,
        maskedKey: "sk-****",
        storageMode: "session_memory",
      },
    ],
    activeSlotId: "primary",
    discoveredModels: [],
    lastModelRefreshMs: null,
    connectionStatus: "connected",
    lastStatusMessage: "OK",
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
    ...overrides,
  };
}

function makeModel(
  id: string,
  overrides?: Partial<UniversalModelRecord>
): UniversalModelRecord {
  return {
    id,
    displayName: id,
    providerType: "openrouter",
    providerInstanceId: "test_gw",
    contextWindow: 32_000,
    capabilities: {
      chat: true,
      reasoning: false,
      image_generation: false,
      vision: false,
      stt: false,
      tts: false,
      video: false,
      embeddings: false,
      document_analysis: false,
      streaming: true,
    },
    pricingTier: "paid",
    discovered: true,
    source: "discovered",
    isAvailable: true,
    ...overrides,
  };
}

test("DEFAULT_CAPABILITY_DEFAULTS has no hardcoded model defaults for text/reasoning/vision/video/embeddings", () => {
  for (const key of ["chat", "reasoning", "vision", "video", "embeddings"] as const) {
    assert.equal(
      isAutoModelSelection(DEFAULT_CAPABILITY_DEFAULTS[key].modelId),
      true,
      `Expected ${key} default modelId to be Auto, got "${DEFAULT_CAPABILITY_DEFAULTS[key].modelId}"`
    );
  }
  assert.equal(isAutoModelSelection(""), true);
  assert.equal(isAutoModelSelection("auto"), true);
  assert.equal(isAutoModelSelection("AUTO"), true);
  assert.equal(isAutoModelSelection("Auto (Recommended)"), true);
  assert.equal(isAutoModelSelection("vendor/custom-model"), false);
});

test("central capability registry tracks all 11 capabilities and keeps unknown unsupported", () => {
  assert.equal(ALL_CENTRAL_CAPABILITIES.length, 11);
  const minimal = makeModel("vendor/minimal-chat", {
    capabilities: {
      chat: true,
      reasoning: false,
      image_generation: false,
      vision: false,
      stt: false,
      tts: false,
      video: false,
      embeddings: false,
    },
  });
  const matrix = getModelCapabilityMatrix(minimal);
  assert.equal(matrix.chat, "verified");
  assert.equal(matrix.reasoning, "unknown");
  assert.equal(matrix.vision, "unknown");
  assert.equal(matrix.image_understanding, "unknown");
  assert.equal(matrix.image_generation, "unknown");
  assert.equal(matrix.image_editing, "unknown");
  assert.equal(matrix.document_analysis, "unknown");
  assert.equal(matrix.stt, "unknown");
  assert.equal(matrix.tts, "unknown");
  assert.equal(matrix.realtime_voice, "unknown");
  assert.equal(matrix.embeddings, "unknown");
  assert.equal(isCapabilityVerifiedForModel(minimal, "image_editing"), false);

  const stratGemini = getProviderDiscoveryStrategy("gemini", "gemini_direct");
  const stratCustom = getProviderDiscoveryStrategy("custom_http", "custom_http");
  const stratGroq = getProviderDiscoveryStrategy("groq", "openai_chat");
  const stratOmni = getProviderDiscoveryStrategy("omniroute", "openai_chat");
  assert.equal(stratGemini.supportsOfficialDiscovery, true);
  assert.equal(stratGroq.supportsOfficialDiscovery, true);
  assert.equal(stratOmni.supportsOfficialDiscovery, true);
  assert.equal(stratCustom.supportsOfficialDiscovery, false);
});

test("adapters refuse empty model IDs instead of substituting hardcoded defaults", async () => {
  await assert.rejects(
    () =>
      executeAnthropicMessages({
        apiKey: "sk-ant-test",
        modelId: "",
        messages: [{ role: "user", content: "Hi" }],
        systemInstruction: "Be brief",
      }),
    /no compatible anthropic model/i
  );
  await assert.rejects(
    () =>
      generateOpenRouterImage({
        apiKey: "sk-or-test",
        modelId: "",
        prompt: "A lamp",
        aspectRatio: "1:1",
      }),
    /no compatible openrouter image/i
  );
  await assert.rejects(
    () =>
      executeCloudflareWorkersChat({
        modelId: "",
        messages: [{ role: "user", content: "Hi" }],
        systemInstruction: "Be brief",
      }),
    /no compatible cloudflare workers ai chat model/i
  );
  await assert.rejects(
    () =>
      synthesizeElevenLabsTts({
        apiKey: "xi-test",
        voiceId: "",
        text: "Hello",
      }),
    /no elevenlabs voice/i
  );
});

test("computeCredentialFingerprint is deterministic per key+endpoint and never leaks the secret", () => {
  const secret = "sk-super-secret-value-12345";
  const fpA1 = computeCredentialFingerprint(secret, "https://api.example.com/v1/");
  const fpA2 = computeCredentialFingerprint(secret, "https://api.example.com/v1");
  const fpB = computeCredentialFingerprint("sk-other-key", "https://api.example.com/v1");
  const fpC = computeCredentialFingerprint(secret, "https://other.example.com/v1");

  assert.equal(fpA1, fpA2);
  assert.notEqual(fpA1, fpB);
  assert.notEqual(fpA1, fpC);
  assert.equal(fpA1.includes(secret), false);
});

test("unknown capabilities default to false and incompatible models are never selected", () => {
  const minimalModel = makeModel("mystery/plain-model", {
    capabilities: {
      chat: true,
      reasoning: false,
      image_generation: false,
      vision: false,
      stt: false,
      tts: false,
      video: false,
      embeddings: false,
    },
  });

  assert.equal(modelSupportsCapability(minimalModel, "chat"), true);
  assert.equal(modelSupportsCapability(minimalModel, "image_understanding"), false);
  assert.equal(modelSupportsCapability(minimalModel, "image_editing"), false);
  assert.equal(modelSupportsCapability(minimalModel, "document_analysis"), false);
  assert.equal(modelSupportsCapability(minimalModel, "realtime_voice"), false);
  assert.equal(modelSupportsCapability(minimalModel, "vision"), false);
  assert.equal(modelSupportsCapability(minimalModel, "image_generation"), false);

  const inst = makeInstance();
  const rankedImg = rankAndSelectModelsForRequest({
    uid: "u_dyn_caps",
    instance: inst,
    credentialFingerprint: "key_test",
    models: [minimalModel],
    capability: "image_generation",
  });
  assert.equal(rankedImg.length, 0);
});

test("dynamic ranking enforces context limits, skips rate-limited models, and prefers lower latency and cost", () => {
  const uid = "u_dyn_rank";
  const inst = makeInstance();
  const credFp = computeCredentialFingerprint("k1", inst.baseUrl);
  resetModelHealth(uid);

  const smallCtx = makeModel("vendor/small-4k", { contextWindow: 4096, pricingTier: "free" });
  const slowModel = makeModel("vendor/slow-128k", {
    contextWindow: 128_000,
    pricingTier: "paid",
    promptPricePer1M: "2.00",
    completionPricePer1M: "4.00",
  });
  const fastFree = makeModel("vendor/fast-free-128k", {
    contextWindow: 128_000,
    pricingTier: "free",
  });
  const rateLimited = makeModel("vendor/limited-128k", {
    contextWindow: 128_000,
    pricingTier: "free",
  });

  const now = Date.now();
  recordModelSuccess({
    uid,
    instanceId: inst.instanceId,
    credentialFingerprint: credFp,
    modelId: slowModel.id,
    latencyMs: 2400,
  });
  recordModelSuccess({
    uid,
    instanceId: inst.instanceId,
    credentialFingerprint: credFp,
    modelId: fastFree.id,
    latencyMs: 320,
  });
  recordModelFailure({
    uid,
    instanceId: inst.instanceId,
    credentialFingerprint: credFp,
    modelId: rateLimited.id,
    category: "rate_limited",
    message: "429 Too Many Requests",
    retryAfterMs: 60_000,
    nowMs: now,
  });

  assert.equal(
    isModelEligibleNow(uid, inst.instanceId, credFp, rateLimited.id, now + 1000),
    false
  );
  assert.equal(
    isModelEligibleNow(uid, inst.instanceId, credFp, rateLimited.id, now + 61_000),
    true
  );

  const requiredCtx = estimateRequiredContextTokens([
    { role: "user", content: "x".repeat(24_000) },
  ]);
  const ranked = rankAndSelectModelsForRequest({
    uid,
    instance: inst,
    credentialFingerprint: credFp,
    models: [smallCtx, slowModel, fastFree, rateLimited],
    capability: "chat",
    requiredContextTokens: requiredCtx,
    nowMs: now + 1000,
  });

  assert.deepEqual(
    ranked.map((m) => m.id),
    ["vendor/fast-free-128k", "vendor/slow-128k"]
  );
});

test("HTTP 404 model_unavailable triggers one-time live discovery refresh and succeeds on newly discovered sibling model", async () => {
  const uid = "u_dyn_404_recover";
  resetModelHealth(uid);
  await ensureUniversalProvidersInitialized(uid);
  await saveProviderKeySlot(uid, "groq", {
    slotId: "primary",
    label: "Primary",
    apiKey: "gsk_test_404_recovery",
  });

  // Seed cache with a deprecated model that will 404
  saveStoredModelCatalogForInstance(
    uid,
    "groq",
    [
      {
        ...makeModel("vendor/deprecated-model", {
          providerType: "groq",
          providerInstanceId: "groq",
          pricingTier: "free",
          contextWindow: 64_000,
        }),
      },
    ],
    {
      endpoint: "https://api.groq.com/openai/v1",
      credentialFingerprint: computeCredentialFingerprint(
        "gsk_test_404_recovery",
        "https://api.groq.com/openai/v1"
      ),
      ttlMs: 60_000,
    }
  );

  let modelDiscoveryCalls = 0;
  const chatModelsAttempted: string[] = [];

  setUniversalFetchForTests(async (input, init) => {
    const url = String(input);
    if (url.endsWith("/models")) {
      modelDiscoveryCalls += 1;
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "vendor/fresh-replacement-2027",
              context_window: 128_000,
              active: true,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    const body = JSON.parse(String(init?.body || "{}")) as { model?: string };
    chatModelsAttempted.push(body.model || "");
    if (body.model === "vendor/deprecated-model") {
      return new Response(
        JSON.stringify({ error: { message: "Model not found" } }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({
        model: body.model,
        choices: [{ message: { content: "Recovered cleanly!" } }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });

  try {
    const res = await executeUniversalTextCapability({
      uid,
      capability: "chat",
      overrideInstanceId: "groq",
      overrideModelId: "",
      messages: [{ role: "user", content: "Hello" }],
      systemInstruction: "Be brief.",
    });

    assert.equal(modelDiscoveryCalls, 1);
    assert.equal(chatModelsAttempted[0], "vendor/deprecated-model");
    assert.equal(chatModelsAttempted.includes("vendor/fresh-replacement-2027"), true);
    assert.equal(res.modelId, "vendor/fresh-replacement-2027");
    assert.equal(res.reply, "Recovered cleanly!");
  } finally {
    setUniversalFetchForTests(null);
  }
});

test("catalog diffing detects newly added and discontinued models and preserves cache on refresh error", () => {
  const uid = "u_dyn_cache";
  const prev = [makeModel("m/old-1"), makeModel("m/kept")];
  const fresh = [makeModel("m/kept"), makeModel("m/new-2")];

  const diff = diffModelCatalogs(prev, fresh);
  assert.deepEqual(diff.addedModelIds, ["m/new-2"]);
  assert.deepEqual(diff.removedModelIds, ["m/old-1"]);
  assert.equal(diff.keptCount, 1);

  saveStoredModelCatalogForInstance(uid, "test_gw", fresh, {
    endpoint: "https://openrouter.ai/api/v1",
    credentialFingerprint: "key_abc",
    ttlMs: 60_000,
    addedModelIds: diff.addedModelIds,
    removedModelIds: diff.removedModelIds,
  });

  recordModelCatalogRefreshError(uid, "test_gw", "Network timeout");
  const status = getModelCatalogCacheStatus(uid, "test_gw");
  assert.equal(status.addedCount, 1);
  assert.equal(status.removedCount, 1);
  assert.equal(status.lastError, "Network timeout");

  const stored = getStoredModelCatalogs(uid)["test_gw"];
  assert.equal(stored.models.length, 2);

  const merged = getMergedModelsForInstance(uid, makeInstance());
  assert.equal(merged.some((m) => m.id === "m/new-2"), true);
});

test("selectDefaultModelForCapability prefers newly discovered models without hardcoded IDs", () => {
  const templateOld = makeModel("legacy/old-template", {
    discovered: false,
    source: "template",
    contextWindow: 128_000,
  });
  const liveNew = makeModel("vendor/brand-new-2027-model", {
    discovered: true,
    source: "discovered",
    contextWindow: 64_000,
  });

  const picked = selectDefaultModelForCapability([templateOld, liveNew], "chat");
  assert.equal(picked?.id, "vendor/brand-new-2027-model");
});

test("runtime selection tracking exposes actual provider and model used", () => {
  const uid = "u_dyn_runtime";
  recordLastRuntimeSelection(uid, "chat", {
    instanceId: "openrouter",
    providerLabel: "OpenRouter",
    modelId: "vendor/discovered-next",
    isAuto: true,
    fallbackUsed: false,
  });

  const latest = getLastRuntimeSelection(uid);
  assert.equal(latest?.providerLabel, "OpenRouter");
  assert.equal(latest?.modelId, "vendor/discovered-next");
  assert.equal(latest?.isAuto, true);
});
