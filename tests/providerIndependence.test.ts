import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { DEFAULT_CAPABILITY_DEFAULTS } from "../src/constants/jarvisDefaults";
import {
  getCapabilityDefaults,
  saveCapabilityDefaults,
  saveRoutingPreferences,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import {
  createUniversalProviderInstance,
  deleteUniversalProviderInstance,
  ensureUniversalProvidersInitialized,
  executeUniversalTextCapability,
  isAutoProviderSelection,
  saveProviderKeySlot,
} from "../src/services/providers/universalProviderService";
import { clearDiagnosticEvents, resetTargetCircuit } from "../src/services/routing/routingEngine";
import { clearUidSessionSecrets } from "../src/services/secureKeyStorage";

const UID = "uid_provider_independence_test";

describe("Provider Independence & Auto Mode (No Gemini Lock)", () => {
  beforeEach(() => {
    wipeUidAccountData(UID);
    clearUidSessionSecrets(UID);
    clearDiagnosticEvents(UID);
    resetTargetCircuit(UID);
  });

  it("defaults chat, reasoning, vision, video, and embeddings to Auto with allowFallback=false", () => {
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.chat.providerInstanceId, "auto");
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.reasoning.providerInstanceId, "auto");
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.vision.providerInstanceId, "auto");
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.video.providerInstanceId, "auto");
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.embeddings.providerInstanceId, "auto");
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.chat.allowFallback, false);
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.reasoning.allowFallback, false);
    assert.equal(isAutoProviderSelection("auto"), true);
    assert.equal(isAutoProviderSelection(""), true);
    assert.equal(isAutoProviderSelection("groq"), false);
  });

  it("returns a provider-neutral error when no provider is configured (never Gemini-specific)", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          messages: [{ role: "user", content: "Hello" }],
          systemInstruction: "Be concise.",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /No AI provider is configured for chat/i);
        assert.equal(err.message.includes("Google Gemini API key is missing"), false);
        return true;
      }
    );
  });

  it("Groq works end-to-end in Auto mode without a Gemini API key", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      label: "Groq Key",
      apiKey: "gsk_indep_groq_test_key_123456",
    });

    const prevFetch = globalThis.fetch;
    let calledUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.groq.com/openai/v1/models")) {
        return Response.json({
          data: [{ id: "llama-3.3-70b-versatile", active: true }],
        });
      }
      if (url.includes("api.groq.com/openai/v1/chat/completions")) {
        calledUrl = url;
        return new Response(
          'data: {"choices":[{"delta":{"content":"Groq independent OK"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      throw new Error(`Unexpected URL called (must not call Gemini): ${url}`);
    }) as typeof fetch;

    try {
      const res = await executeUniversalTextCapability({
        uid: UID,
        capability: "chat",
        messages: [{ role: "user", content: "Hi" }],
        systemInstruction: "Be concise.",
      });
      assert.equal(res.instanceId, "groq");
      assert.equal(res.modelId, "llama-3.3-70b-versatile");
      assert.equal(res.fallbackUsed, false);
      assert.equal(res.reply, "Groq independent OK");
      assert.ok(calledUrl.includes("api.groq.com"));
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("Kilo Gateway works independently in Auto mode without Gemini", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "kilo_gateway", {
      slotId: "primary",
      label: "Kilo Key",
      apiKey: "kilo_indep_test_token_123456",
    });

    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.kilo.ai/api/gateway/models")) {
        return Response.json({
          data: [{ id: "kilo-auto/balanced", active: true }],
        });
      }
      if (url.includes("api.kilo.ai/api/gateway/chat/completions")) {
        return new Response(
          'data: {"choices":[{"delta":{"content":"Kilo independent OK"}}]}\n\ndata: [DONE]\n\n',
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      throw new Error(`Unexpected URL called: ${url}`);
    }) as typeof fetch;

    try {
      const res = await executeUniversalTextCapability({
        uid: UID,
        capability: "chat",
        messages: [{ role: "user", content: "Hi Kilo" }],
        systemInstruction: "Be concise.",
      });
      assert.equal(res.instanceId, "kilo_gateway");
      assert.equal(res.modelId, "kilo-auto/balanced");
      assert.equal(res.reply, "Kilo independent OK");
      assert.equal(res.fallbackUsed, false);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it("auto-heals legacy hardcoded Gemini default when Groq key is saved and Gemini is unconfigured", async () => {
    await ensureUniversalProvidersInitialized(UID);
    saveCapabilityDefaults(UID, {
      chat: { providerInstanceId: "gemini", modelId: "", allowFallback: false },
      reasoning: { providerInstanceId: "gemini", modelId: "", allowFallback: false },
    });

    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      label: "Groq Key",
      apiKey: "gsk_autoheal_test_123456",
    });

    const caps = getCapabilityDefaults(UID);
    assert.equal(caps.chat.providerInstanceId, "auto");
    assert.equal(caps.reasoning.providerInstanceId, "auto");
    assert.equal(caps.chat.allowFallback, false);
  });

  it("manual provider selection returns provider-specific error and never silently falls back", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      label: "Groq Key",
      apiKey: "gsk_manual_test_123456",
    });
    saveRoutingPreferences(UID, { autoFailoverEnabled: true });

    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID,
          capability: "chat",
          messages: [{ role: "user", content: "Manual Gemini" }],
          systemInstruction: "Be concise.",
          overrideInstanceId: "gemini",
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Gemini API key is missing/i);
        return true;
      }
    );
  });

  it("deleting a custom provider resets capability bindings to auto instead of gemini", async () => {
    await ensureUniversalProvidersInitialized(UID);
    const custom = await createUniversalProviderInstance(UID, {
      providerType: "openai_compatible",
      displayName: "My Custom Relay",
      baseUrl: "https://relay.example.com/v1",
      protocol: "openai_chat",
    });
    saveCapabilityDefaults(UID, {
      chat: { providerInstanceId: custom.instanceId, modelId: "", allowFallback: false },
    });
    await deleteUniversalProviderInstance(UID, custom.instanceId);
    const caps = getCapabilityDefaults(UID);
    assert.equal(caps.chat.providerInstanceId, "auto");
  });
});
