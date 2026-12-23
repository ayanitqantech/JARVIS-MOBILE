import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  getCapabilityDefaults,
  saveCapabilityDefaults,
  saveStoredModelCatalogForInstance,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import { isGatewayProviderType } from "../src/services/providers/officialKeyLinks";
import { setUniversalFetchForTests } from "../src/services/providers/universalHttp";
import {
  ensureUniversalProvidersInitialized,
  executeUniversalTextCapability,
  isModelSelectableProvider,
  saveProviderKeySlot,
  setCapabilityDefaultBinding,
  updateUniversalProviderInstance,
} from "../src/services/providers/universalProviderService";
import {
  computeCredentialFingerprint,
  resetModelHealth,
} from "../src/services/routing/dynamicModelRouter";
import type { BuiltInProviderId, UniversalModelRecord } from "../src/types/jarvis";

const TEST_UID = "test_direct_vs_gateway_sep";

function makeChatModel(
  id: string,
  providerType: BuiltInProviderId,
  isAvailable = true
): UniversalModelRecord {
  return {
    id,
    displayName: id,
    providerType,
    isAvailable,
    discovered: true,
    source: "discovered",
    pricingTier: "free",
    contextWindow: 128000,
    capabilities: {
      chat: true,
      reasoning: true,
      image_generation: false,
      vision: false,
      stt: false,
      tts: false,
      video: false,
      embeddings: false,
    },
  };
}

function makeOpenAiSse(model: string, text: string): Response {
  const payload = [
    `data: ${JSON.stringify({ id: "cmp_1", model, choices: [{ delta: { content: text } }] })}\n\n`,
    "data: [DONE]\n\n",
  ].join("");
  return new Response(payload, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

test.beforeEach(() => {
  wipeUidAccountData(TEST_UID);
  resetModelHealth(TEST_UID);
  setUniversalFetchForTests(null);
});

test.afterEach(() => {
  setUniversalFetchForTests(null);
});

test("isModelSelectableProvider strictly separates direct providers from AI gateways", () => {
  const directTypes: BuiltInProviderId[] = [
    "gemini",
    "groq",
    "openai",
    "anthropic",
    "deepseek",
    "xai",
    "mistral",
    "together",
    "fireworks",
    "cloudflare",
    "huggingface",
    "pollinations",
    "elevenlabs",
    "custom_http",
  ];
  const gatewayTypes: BuiltInProviderId[] = [
    "openrouter",
    "kilo_gateway",
    "omniroute",
    "openai_compatible",
  ];

  for (const t of directTypes) {
    assert.equal(isGatewayProviderType(t), false, `${t} must be a direct provider`);
    assert.equal(
      isModelSelectableProvider({ providerType: t }),
      false,
      `${t} must NOT allow manual model selection`
    );
  }
  for (const t of gatewayTypes) {
    assert.equal(isGatewayProviderType(t), true, `${t} must be a gateway`);
    assert.equal(
      isModelSelectableProvider({ providerType: t }),
      true,
      `${t} must allow manual model selection`
    );
  }
});

test("direct providers strip manual model bindings on write and ignore legacy overrides at runtime", async () => {
  await ensureUniversalProvidersInitialized(TEST_UID);
  await saveProviderKeySlot(TEST_UID, "groq", {
    slotId: "primary",
    apiKey: "gsk_direct_dynamic_only_1234",
  });

  // setCapabilityDefaultBinding clears manual modelId for direct providers
  const caps = await setCapabilityDefaultBinding(TEST_UID, "chat", {
    providerInstanceId: "groq",
    modelId: "legacy-locked-model-999",
    allowFallback: false,
  });
  assert.equal(caps.chat.modelId, "");

  // updateUniversalProviderInstance strips selectedModelId on direct providers
  const updatedDirect = await updateUniversalProviderInstance(TEST_UID, "groq", {
    selectedModelId: "should-be-ignored-model",
  });
  assert.equal(updatedDirect.selectedModelId, undefined);

  // Even if a legacy bucket stored a manual modelId, runtime ignores it and selects dynamically from discovered catalog
  saveCapabilityDefaults(TEST_UID, {
    chat: {
      providerInstanceId: "groq",
      modelId: "stale-nonexistent-model",
      allowFallback: false,
    },
  });
  saveStoredModelCatalogForInstance(
    TEST_UID,
    "groq",
    [makeChatModel("vendor/live-chat-alpha", "groq", true)],
    {
      endpoint: "https://api.groq.com/openai/v1",
      credentialFingerprint: computeCredentialFingerprint(
        "gsk_direct_dynamic_only_1234",
        "https://api.groq.com/openai/v1"
      ),
    }
  );

  const sentModels: string[] = [];
  setUniversalFetchForTests(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body || "{}"));
      sentModels.push(String(body.model));
      return makeOpenAiSse(String(body.model), "Dynamic direct reply");
    }
    return new Response("{}", { status: 404 });
  });

  const res = await executeUniversalTextCapability({
    uid: TEST_UID,
    capability: "chat",
    overrideInstanceId: "groq",
    overrideModelId: "whisper-large-v3-turbo", // must be ignored for direct provider
    messages: [{ role: "user", content: "Hello" }],
    systemInstruction: "Be concise.",
  });

  assert.equal(res.reply, "Dynamic direct reply");
  assert.equal(res.modelId, "vendor/live-chat-alpha");
  assert.deepEqual(sentModels, ["vendor/live-chat-alpha"]);
});

test("AI gateways persist selectedModelId, respect compatible selection, and report unavailable models recommending Auto", async () => {
  await ensureUniversalProvidersInitialized(TEST_UID);
  await saveProviderKeySlot(TEST_UID, "openrouter", {
    slotId: "primary",
    apiKey: "sk-or-v1-gateway-test-5678",
  });

  const updatedGw = await updateUniversalProviderInstance(TEST_UID, "openrouter", {
    selectedModelId: "acme/gateway-chosen",
  });
  assert.equal(updatedGw.selectedModelId, "acme/gateway-chosen");

  saveStoredModelCatalogForInstance(
    TEST_UID,
    "openrouter",
    [
      makeChatModel("acme/gateway-chosen", "openrouter", true),
      makeChatModel("acme/gateway-retired", "openrouter", false),
    ],
    {
      endpoint: "https://openrouter.ai/api/v1",
      credentialFingerprint: computeCredentialFingerprint(
        "sk-or-v1-gateway-test-5678",
        "https://openrouter.ai/api/v1"
      ),
    }
  );

  const sentModels: string[] = [];
  setUniversalFetchForTests(async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/chat/completions")) {
      const body = JSON.parse(String(init?.body || "{}"));
      sentModels.push(String(body.model));
      if (body.model === "acme/gateway-404") {
        return new Response(
          JSON.stringify({ error: { message: "Model not found" } }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      return makeOpenAiSse(String(body.model), "Gateway reply");
    }
    return new Response("{}", { status: 404 });
  });

  // 1. Respects persisted gateway selectedModelId
  await setCapabilityDefaultBinding(TEST_UID, "chat", {
    providerInstanceId: "openrouter",
    modelId: "",
    allowFallback: true,
  });
  assert.equal(getCapabilityDefaults(TEST_UID).chat.providerInstanceId, "openrouter");

  const okRes = await executeUniversalTextCapability({
    uid: TEST_UID,
    capability: "chat",
    messages: [{ role: "user", content: "Hi gateway" }],
    systemInstruction: "Short.",
  });
  assert.equal(okRes.modelId, "acme/gateway-chosen");
  assert.deepEqual(sentModels, ["acme/gateway-chosen"]);

  // 2. Unavailable catalog model is blocked with message recommending Auto
  await assert.rejects(
    () =>
      executeUniversalTextCapability({
        uid: TEST_UID,
        capability: "chat",
        overrideInstanceId: "openrouter",
        overrideModelId: "acme/gateway-retired",
        messages: [{ role: "user", content: "Hi" }],
        systemInstruction: "Short.",
      }),
    /unavailable.*Auto \(Recommended\)/i
  );

  // 3. HTTP 404 on a manually selected gateway model notifies user and recommends Auto
  await assert.rejects(
    () =>
      executeUniversalTextCapability({
        uid: TEST_UID,
        capability: "chat",
        overrideInstanceId: "openrouter",
        overrideModelId: "acme/gateway-404",
        messages: [{ role: "user", content: "Hi" }],
        systemInstruction: "Short.",
      }),
    /Selected gateway model.*Auto \(Recommended\)/i
  );
});

test("UI components gate model selection dropdowns strictly on AI Gateways", () => {
  const root = process.cwd();
  const apiHub = fs.readFileSync(
    path.join(root, "src/components/settings/ApiManagementHub.tsx"),
    "utf8"
  );
  const chatWorkspace = fs.readFileSync(
    path.join(root, "src/components/ChatWorkspace.tsx"),
    "utf8"
  );
  const universalPanel = fs.readFileSync(
    path.join(root, "src/components/settings/UniversalProvidersPanel.tsx"),
    "utf8"
  );
  const imagePanel = fs.readFileSync(
    path.join(root, "src/components/settings/ImageFileSettingsPanel.tsx"),
    "utf8"
  );

  assert.match(apiHub, /isGatewayTarget && key !== "stt" && key !== "tts"/);
  assert.match(apiHub, /Automatic model handling/);
  assert.match(apiHub, /Gateway Model Selection/);
  assert.match(apiHub, /Auto \(Recommended\)/);
  assert.match(chatWorkspace, /overrideInstanceId && isOverrideGateway && overrideModels\.length > 0/);
  assert.match(universalPanel, /isGatewayProviderType\(selectedInst\.providerType\)/);
  assert.match(universalPanel, /Automatic model handling/);
  assert.doesNotMatch(universalPanel, /FLUX\.1 Schnell/);
  assert.match(imagePanel, /isGatewayProviderType\(selectedImageInstance\.providerType\)/);
  assert.doesNotMatch(imagePanel, /FLUX\.1 Schnell/);
});
