import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  DEFAULT_CAPABILITY_DEFAULTS,
  DEFAULT_IMAGE_FILE_SETTINGS,
  VERIFIED_FREE_IMAGE_DEFAULT,
} from "../src/constants/jarvisDefaults";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import { assertPayloadContainsNoSecrets } from "../src/services/backup/backupCrypto";
import {
  buildBackupPayloadForUid,
  createEncryptedBackupEnvelope,
  restoreFromEncryptedEnvelope,
} from "../src/services/backup/backupService";
import { generateImageWithSlots } from "../src/services/imageGenService";
import {
  getCapabilityDefaults,
  getImageFileSettings,
  saveImageFileSettings,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import {
  assertSafeUniversalBaseUrl,
  createUniversalProviderInstance,
  deleteUniversalProviderInstance,
  ensureUniversalProvidersInitialized,
  executeUniversalDirectImageGeneration,
  executeUniversalEmbeddings,
  executeUniversalTextCapability,
  refreshInstanceModelsAndCredits,
  saveProviderKeySlot,
  setCapabilityDefaultBinding,
  synthesizeWithUniversalTts,
  testUniversalProviderInstance,
  transcribeWithUniversalStt,
  updateUniversalProviderInstance,
} from "../src/services/providers/universalProviderService";
import { setUniversalFetchForTests } from "../src/services/providers/universalHttp";
import { isFreeOpenRouterTextOnlyModel } from "../src/services/providers/universalModelRegistry";
import {
  clearUidSessionSecrets,
  setScopedApiKey,
} from "../src/services/secureKeyStorage";

const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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
  };
}

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

const UID_1 = "uid_univ_test_1";
const UID_2 = "uid_univ_test_2";

describe("Universal AI Provider System & Verified Free Image Default", () => {
  beforeEach(() => {
    ensureWindowAndLocalStorage();
    wipeUidAccountData(UID_1);
    wipeUidAccountData(UID_2);
    clearUidSessionSecrets(UID_1);
    clearUidSessionSecrets(UID_2);
    setApiClientTokenProviderForTests(async () => "mock_firebase_id_token");
  });

  afterEach(() => {
    setUniversalFetchForTests(null);
    setApiClientFetchForTests(null);
    setApiClientTokenProviderForTests(null);
  });

  it("initializes fresh accounts with Cloudflare FLUX.1 Schnell verified free image default and preserves customization across reloads and backup/restore", async () => {
    assert.equal(DEFAULT_IMAGE_FILE_SETTINGS.imageGenProvider, "cloudflare");
    assert.equal(
      DEFAULT_IMAGE_FILE_SETTINGS.imageGenModelId,
      VERIFIED_FREE_IMAGE_DEFAULT.modelId
    );
    assert.equal(
      DEFAULT_CAPABILITY_DEFAULTS.image_generation.providerInstanceId,
      VERIFIED_FREE_IMAGE_DEFAULT.instanceId
    );
    assert.equal(
      DEFAULT_CAPABILITY_DEFAULTS.image_generation.modelId,
      VERIFIED_FREE_IMAGE_DEFAULT.modelId
    );
    assert.equal(DEFAULT_CAPABILITY_DEFAULTS.image_generation.strictFreeOnly, true);

    const providers = await ensureUniversalProvidersInitialized(UID_1);
    assert.ok(providers.length >= 12);
    const freshDefaults = getCapabilityDefaults(UID_1);
    assert.equal(freshDefaults.image_generation.providerInstanceId, "cloudflare");
    assert.equal(
      freshDefaults.image_generation.modelId,
      "@cf/black-forest-labs/flux-1-schnell"
    );

    // Customize to OpenAI + custom model and verify reload & backup/restore do NOT overwrite
    await setCapabilityDefaultBinding(UID_1, "image_generation", {
      providerInstanceId: "openai",
      modelId: "gpt-image-1",
      allowFallback: false,
      strictFreeOnly: false,
    });
    saveImageFileSettings(UID_1, {
      imageGenProvider: "openai",
      imageGenInstanceId: "openai",
      imageGenModelId: "gpt-image-1",
      userCustomizedImageDefault: true,
      strictFreeImageProtection: false,
    });

    // Simulate reload re-initialization
    await ensureUniversalProvidersInitialized(UID_1);
    assert.equal(getCapabilityDefaults(UID_1).image_generation.providerInstanceId, "openai");
    assert.equal(getImageFileSettings(UID_1).imageGenModelId, "gpt-image-1");

    // Backup & restore into wiped UID_1 simulates fresh device while preserving user customization
    const { envelope } = await createEncryptedBackupEnvelope(
      UID_1,
      "passphrase-strong-123",
      "local_file",
      { allowDuplicate: true }
    );
    wipeUidAccountData(UID_1);
    const restoreSummary = await restoreFromEncryptedEnvelope({
      uid: UID_1,
      envelope,
      passphrase: "passphrase-strong-123",
    });
    assert.ok(restoreSummary.restoredAtMs > 0);
    assert.equal(getCapabilityDefaults(UID_1).image_generation.providerInstanceId, "openai");
    assert.equal(getImageFileSettings(UID_1).imageGenModelId, "gpt-image-1");
  });

  it("enforces strict free protection: Cloudflare 429 and OpenRouter :free 429 never silently fall back to paid providers, and :free text models cannot generate images", async () => {
    await ensureUniversalProvidersInitialized(UID_1);
    await setScopedApiKey(UID_1, "gemini_image_primary", "AIzaPaidGeminiKey");

    let calledGeminiImage = false;
    setApiClientFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/image/generate")) {
        return new Response(
          JSON.stringify({
            error: "Cloudflare daily free Neurons quota reached (HTTP 429).",
            errorType: "quota",
          }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/gemini/image/generate")) {
        calledGeminiImage = true;
      }
      return new Response("unexpected", { status: 500 });
    });

    await assert.rejects(
      () =>
        generateImageWithSlots({
          uid: UID_1,
          prompt: "cyberpunk skyline",
          mode: "generate",
          aspectRatio: "1:1",
        }),
      /quota|neurons|429/i
    );
    assert.equal(calledGeminiImage, false);

    // Reject :free text models for OpenRouter image generation & capability defaults
    assert.equal(isFreeOpenRouterTextOnlyModel("openrouter/free"), true);
    assert.equal(
      isFreeOpenRouterTextOnlyModel("meta-llama/llama-3.3-70b-instruct:free"),
      true
    );
    await assert.rejects(
      () =>
        setCapabilityDefaultBinding(UID_1, "image_generation", {
          providerInstanceId: "openrouter",
          modelId: "openrouter/free",
          allowFallback: false,
        }),
      /text-only free model/i
    );

    await saveProviderKeySlot(UID_1, "openrouter", {
      slotId: "primary",
      label: "Primary",
      apiKey: "sk-or-v1-test-key-0001",
    });
    await setCapabilityDefaultBinding(UID_1, "chat", {
      providerInstanceId: "openrouter",
      modelId: "openrouter/free",
      allowFallback: true,
      strictFreeOnly: true,
    });
    await saveProviderKeySlot(UID_1, "openai", {
      slotId: "primary",
      label: "Paid OpenAI",
      apiKey: "sk-paid-openai-9999",
    });

    let openAiChatCalled = false;
    setUniversalFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("openrouter.ai/api/v1/chat/completions")) {
        return new Response(
          JSON.stringify({ error: { message: "Free rate limit exceeded" } }),
          { status: 429, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("api.openai.com")) {
        openAiChatCalled = true;
      }
      return new Response("{}", { status: 500 });
    });

    await assert.rejects(
      () =>
        executeUniversalTextCapability({
          uid: UID_1,
          capability: "chat",
          messages: [{ role: "user", content: "hi" }],
          systemInstruction: "You are helpful.",
        }),
      /rate limit|429/i
    );
    assert.equal(openAiChatCalled, false);
  });

  it("supports OpenRouter discovery (/models + /images/models), /credits check, streaming chat, dedicated /images, and multimodal /chat/completions image extraction", async () => {
    await ensureUniversalProvidersInitialized(UID_1);
    await saveProviderKeySlot(UID_1, "openrouter", {
      slotId: "primary",
      label: "Main",
      apiKey: "sk-or-v1-abc12345",
    });

    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://openrouter.ai/api/v1/models") {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "openrouter/free",
                name: "OpenRouter Free Router",
                architecture: { input_modalities: ["text"], output_modalities: ["text"] },
                pricing: { prompt: "0", completion: "0" },
              },
              {
                id: "deepseek/deepseek-r1-0528:free",
                name: "DeepSeek R1 Free",
                architecture: { input_modalities: ["text"], output_modalities: ["text"] },
                pricing: { prompt: "0", completion: "0" },
                supported_parameters: ["reasoning"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://openrouter.ai/api/v1/images/models") {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "black-forest-labs/flux.2-pro",
                name: "FLUX.2 Pro",
                architecture: { input_modalities: ["text"], output_modalities: ["image"] },
                pricing: { image: "0.03" },
              },
              {
                id: "google/gemini-3.1-flash-lite-image",
                name: "Gemini 3.1 Flash Lite Image",
                architecture: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] },
                pricing: { image: "0.02" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://openrouter.ai/api/v1/credits") {
        return new Response(
          JSON.stringify({ data: { total_credits: 12.5, total_usage: 2.5 } }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://openrouter.ai/api/v1/chat/completions") {
        const body = JSON.parse(String(init?.body || "{}")) as {
          modalities?: string[];
          stream?: boolean;
        };
        if (body.modalities?.includes("image")) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    images: [
                      {
                        image_url: {
                          url: `data:image/png;base64,${VALID_PNG_BASE64}`,
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return makeSseResponse([
          'data: {"model":"openrouter/free","choices":[{"delta":{"content":"Hello "}}]}\n\n',
          'data: {"model":"openrouter/free","choices":[{"delta":{"content":"from OpenRouter"}}]}\n\n',
          "data: [DONE]\n\n",
        ]);
      }
      if (url === "https://openrouter.ai/api/v1/images") {
        return new Response(
          JSON.stringify({ data: [{ b64_json: VALID_PNG_BASE64 }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });

    const refreshed = await refreshInstanceModelsAndCredits(UID_1, "openrouter", {
      forceRefresh: true,
    });
    assert.ok(refreshed.models.some((m) => m.id === "deepseek/deepseek-r1-0528:free" && m.pricingTier === "free"));
    assert.ok(refreshed.models.some((m) => m.id === "black-forest-labs/flux.2-pro" && m.capabilities.image_generation));
    assert.equal(refreshed.creditsSummary?.remainingCredits, 10);

    const streamedChunks: string[] = [];
    const chatRes = await executeUniversalTextCapability({
      uid: UID_1,
      capability: "chat",
      overrideInstanceId: "openrouter",
      overrideModelId: "openrouter/free",
      messages: [{ role: "user", content: "Say hello" }],
      systemInstruction: "Be concise.",
      onStreamText: (acc) => streamedChunks.push(acc),
    });
    assert.equal(chatRes.reply, "Hello from OpenRouter");
    assert.ok(streamedChunks.length >= 2);

    const dedicatedImg = await executeUniversalDirectImageGeneration({
      uid: UID_1,
      instanceId: "openrouter",
      modelId: "black-forest-labs/flux.2-pro",
      prompt: "mountain sunrise",
      aspectRatio: "16:9",
      quality: "balanced",
    });
    assert.equal(dedicatedImg.images.length, 1);

    const multimodalImg = await executeUniversalDirectImageGeneration({
      uid: UID_1,
      instanceId: "openrouter",
      modelId: "google/gemini-3.1-flash-lite-image",
      prompt: "minimal logo",
      aspectRatio: "1:1",
      quality: "fast",
    });
    assert.equal(multimodalImg.images.length, 1);
    assert.ok(multimodalImg.images[0].dataUrl.startsWith("data:image/png;base64,"));
  });

  it("supports OpenAI Responses API streaming, n=2 multi-image generation, Whisper STT, TTS, and Embeddings", async () => {
    await ensureUniversalProvidersInitialized(UID_1);
    await saveProviderKeySlot(UID_1, "openai", {
      slotId: "primary",
      label: "OpenAI",
      apiKey: "sk-openai-live-test-1234",
    });
    await updateUniversalProviderInstance(UID_1, "openai", {
      protocol: "openai_responses",
    });

    setUniversalFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.openai.com/v1/responses") {
        return makeSseResponse([
          'data: {"type":"response.output_text.delta","delta":"Responses "}\n\n',
          'data: {"type":"response.output_text.delta","delta":"stream works"}\n\n',
          "data: [DONE]\n\n",
        ]);
      }
      if (url === "https://api.openai.com/v1/images/generations") {
        return new Response(
          JSON.stringify({
            data: [
              { b64_json: VALID_PNG_BASE64 },
              { b64_json: VALID_PNG_BASE64 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://api.openai.com/v1/audio/transcriptions") {
        return new Response(JSON.stringify({ text: "hello from whisper" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://api.openai.com/v1/audio/speech") {
        return new Response(new Uint8Array([73, 68, 51, 3, 0]), {
          status: 200,
          headers: { "Content-Type": "audio/mpeg" },
        });
      }
      if (url === "https://api.openai.com/v1/embeddings") {
        return new Response(
          JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3] }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });

    const respText = await executeUniversalTextCapability({
      uid: UID_1,
      capability: "chat",
      overrideInstanceId: "openai",
      overrideModelId: "gpt-4.1-mini",
      messages: [{ role: "user", content: "Test responses" }],
      systemInstruction: "Short.",
      onStreamText: () => {},
    });
    assert.equal(respText.reply, "Responses stream works");

    const imgGen = await generateImageWithSlots({
      uid: UID_1,
      prompt: "two futuristic icons",
      mode: "generate",
      aspectRatio: "1:1",
      providerId: "openai",
      instanceId: "openai",
      modelId: "gpt-image-1",
      numberOfImages: 2,
    });
    assert.equal(imgGen.mediaList?.length, 2);

    const stt = await transcribeWithUniversalStt({
      uid: UID_1,
      overrideInstanceId: "openai",
      audioBlob: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }),
    });
    assert.equal(stt.text, "hello from whisper");

    const tts = await synthesizeWithUniversalTts({
      uid: UID_1,
      instanceId: "openai",
      text: "Testing speech output",
      voice: "alloy",
    });
    assert.ok(tts.audioDataUrl.startsWith("data:audio/mpeg;base64,"));

    const emb = await executeUniversalEmbeddings({
      uid: UID_1,
      overrideInstanceId: "openai",
      input: "hello world",
    });
    assert.deepEqual(emb.vectors, [[0.1, 0.2, 0.3]]);
  });

  it("supports Anthropic /models, /v1/messages headers, consecutive turn merging, PDF block, and SSE streaming", async () => {
    await ensureUniversalProvidersInitialized(UID_1);
    await saveProviderKeySlot(UID_1, "anthropic", {
      slotId: "primary",
      label: "Claude",
      apiKey: "sk-ant-api03-test-key",
    });

    let capturedHeaders: Headers | Record<string, string> | undefined;
    let capturedBody: { messages?: Array<{ role: string; content: unknown }> } = {};

    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.anthropic.com/v1/models") {
        return new Response(
          JSON.stringify({
            data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url === "https://api.anthropic.com/v1/messages") {
        capturedHeaders = init?.headers as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body || "{}"));
        return makeSseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-sonnet-4-5"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude "} }\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"verified."} }\n\n',
        ]);
      }
      return new Response("{}", { status: 404 });
    });

    const testRes = await testUniversalProviderInstance(UID_1, "anthropic");
    assert.equal(testRes.ok, true);

    const res = await executeUniversalTextCapability({
      uid: UID_1,
      capability: "reasoning",
      overrideInstanceId: "anthropic",
      overrideModelId: "claude-sonnet-4-5",
      messages: [
        { role: "user", content: "First part" },
        {
          role: "user",
          content: "Second part with PDF",
          attachments: [
            {
              kind: "document",
              name: "spec.pdf",
              mimeType: "application/pdf",
              base64Data: "JVBERi0xLjQK",
            },
          ],
        },
      ],
      systemInstruction: "Analyze carefully.",
      onStreamText: () => {},
    });

    assert.equal(res.reply, "Claude verified.");
    assert.equal((capturedHeaders as Record<string, string>)["x-api-key"], "sk-ant-api03-test-key");
    assert.equal(
      (capturedHeaders as Record<string, string>)["anthropic-dangerous-direct-browser-access"],
      "true"
    );
    // Consecutive user turns merged into 1 alternating user message containing PDF document block
    assert.equal(capturedBody.messages?.length, 1);
    const contentBlocks = capturedBody.messages?.[0]?.content as Array<{ type?: string }>;
    assert.ok(contentBlocks.some((b) => b.type === "document"));
  });

  it("supports Hugging Face 402 clarity, Pollinations image via proxy, Custom HTTP JSONPath, SSRF validation, and multi-key failover without wiping keys", async () => {
    await ensureUniversalProvidersInitialized(UID_1);

    // SSRF guard rejects plain HTTP & localhost/RFC1918
    assert.throws(() => assertSafeUniversalBaseUrl("http://api.openai.com/v1"), /HTTPS/);
    assert.throws(() => assertSafeUniversalBaseUrl("https://127.0.0.1/v1"), /blocked/);
    assert.throws(() => assertSafeUniversalBaseUrl("https://192.168.1.10/v1"), /blocked/);

    // Custom HTTP instance + JSONPath extraction
    const customInst = await createUniversalProviderInstance(UID_1, {
      providerType: "custom_http",
      displayName: "My Custom Image & Chat Gateway",
      initialApiKey: "custom-secret-token-777",
      customHttp: {
        endpointUrl: "https://gateway.example.org/generate",
        method: "POST",
        authType: "header",
        authHeaderName: "X-Custom-Auth",
        requestTemplateJson: '{"prompt":"{{prompt}}","model":"{{model}}"}',
        responseKind: "image_json",
        responseImagePath: "result.images[0].b64",
      },
    });
    assert.ok(customInst.instanceId.startsWith("custom_http_"));

    await saveProviderKeySlot(UID_1, "huggingface", {
      slotId: "primary",
      label: "HF",
      apiKey: "hf_test_token_123",
    });
    await saveProviderKeySlot(UID_1, "pollinations", {
      slotId: "primary",
      label: "Pollen",
      apiKey: "pk_pollen_test_123",
    });

    // Multi-key failover on Groq (primary 429 -> backup 200), keeping both keys intact
    await saveProviderKeySlot(UID_1, "groq", {
      slotId: "primary",
      label: "Primary",
      apiKey: "gsk_primary_rate_limited",
      priority: 1,
      makePrimary: true,
    });
    await saveProviderKeySlot(UID_1, "groq", {
      slotId: "backup",
      label: "Backup",
      apiKey: "gsk_backup_working_key",
      priority: 2,
    });

    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("api.groq.com")) {
        const auth = (init?.headers as Record<string, string>)?.Authorization || "";
        if (auth.includes("gsk_primary_rate_limited")) {
          return new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
            status: 429,
          });
        }
        return new Response(
          JSON.stringify({
            model: "llama-3.3-70b-versatile",
            choices: [{ message: { content: "Recovered via backup slot!" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    });

    setApiClientFetchForTests(async (_input, init) => {
      const proxyReq = JSON.parse(String(init?.body || "{}")) as {
        url: string;
        headers?: Record<string, string>;
      };
      if (proxyReq.url.includes("router.huggingface.co")) {
        return new Response(
          JSON.stringify({ error: "Prepaid credits required" }),
          { status: 402, headers: { "Content-Type": "application/json" } }
        );
      }
      if (proxyReq.url.includes("gen.pollinations.ai")) {
        return new Response(
          JSON.stringify({
            dataUrl: `data:image/png;base64,${VALID_PNG_BASE64}`,
            mimeType: "image/png",
            base64Data: VALID_PNG_BASE64,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (proxyReq.url === "https://gateway.example.org/generate") {
        assert.equal(proxyReq.headers?.["X-Custom-Auth"], "custom-secret-token-777");
        return new Response(
          JSON.stringify({ result: { images: [{ b64: VALID_PNG_BASE64 }] } }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    });

    const groqOut = await executeUniversalTextCapability({
      uid: UID_1,
      capability: "chat",
      overrideInstanceId: "groq",
      messages: [{ role: "user", content: "ping" }],
      systemInstruction: "Short.",
    });
    assert.equal(groqOut.reply, "Recovered via backup slot!");
    assert.equal(groqOut.slotUsed, "backup");

    // Verify primary key slot wasn't deleted by failover
    const afterGroq = (await ensureUniversalProvidersInitialized(UID_1)).find(
      (p) => p.instanceId === "groq"
    );
    assert.equal(afterGroq?.keySlots.filter((s) => s.hasKey).length, 2);

    await assert.rejects(
      () =>
        executeUniversalDirectImageGeneration({
          uid: UID_1,
          instanceId: "huggingface",
          modelId: "black-forest-labs/FLUX.1-schnell",
          prompt: "sunset",
          aspectRatio: "1:1",
          quality: "fast",
        }),
      /402|credits|billing/i
    );

    const pollImg = await executeUniversalDirectImageGeneration({
      uid: UID_1,
      instanceId: "pollinations",
      modelId: "flux",
      prompt: "sunset",
      aspectRatio: "1:1",
      quality: "fast",
    });
    assert.equal(pollImg.images.length, 1);

    const customImg = await executeUniversalDirectImageGeneration({
      uid: UID_1,
      instanceId: customInst.instanceId,
      prompt: "logo",
      aspectRatio: "1:1",
      quality: "fast",
    });
    assert.equal(customImg.images.length, 1);

    // Deleting custom instance resets smoothly without deleting unrelated instances
    await deleteUniversalProviderInstance(UID_1, customInst.instanceId);
    const afterDelete = await ensureUniversalProvidersInitialized(UID_1);
    assert.equal(
      afterDelete.some((p) => p.instanceId === customInst.instanceId),
      false
    );
  });

  it("strips all universal secrets and custom headers from backups while routing separate capabilities cleanly", async () => {
    await ensureUniversalProvidersInitialized(UID_1);
    await saveProviderKeySlot(UID_1, "groq", {
      slotId: "primary",
      label: "Groq",
      apiKey: "gsk_super_secret_key_value",
    });
    await saveProviderKeySlot(UID_1, "deepseek", {
      slotId: "primary",
      label: "DeepSeek",
      apiKey: "sk-deepseek-secret-key-value",
    });
    await createUniversalProviderInstance(UID_1, {
      providerType: "custom_http",
      displayName: "Private Gateway",
      initialApiKey: "bearer_top_secret_abc",
      customHttp: {
        endpointUrl: "https://private.example.org/chat",
        method: "POST",
        authType: "bearer",
        extraHeaders: { Authorization: "Bearer secret_header_leak" },
        requestTemplateJson: '{"prompt":"{{prompt}}"}',
        responseKind: "text_json",
        responseTextPath: "text",
      },
    });

    await setCapabilityDefaultBinding(UID_1, "chat", {
      providerInstanceId: "groq",
      modelId: "llama-3.3-70b-versatile",
      allowFallback: false,
    });
    await setCapabilityDefaultBinding(UID_1, "reasoning", {
      providerInstanceId: "deepseek",
      modelId: "deepseek-reasoner",
      allowFallback: false,
    });

    // Updating reasoning binding did NOT overwrite chat binding
    const caps = getCapabilityDefaults(UID_1);
    assert.equal(caps.chat.providerInstanceId, "groq");
    assert.equal(caps.reasoning.providerInstanceId, "deepseek");
    assert.equal(caps.image_generation.providerInstanceId, "cloudflare");

    const payload = await buildBackupPayloadForUid(UID_1);
    const serialized = JSON.stringify(payload);
    assertPayloadContainsNoSecrets(serialized);
    assert.equal(serialized.includes("gsk_super_secret_key_value"), false);
    assert.equal(serialized.includes("sk-deepseek-secret-key-value"), false);
    assert.equal(serialized.includes("bearer_top_secret_abc"), false);
    assert.equal(serialized.includes("secret_header_leak"), false);
  });
});
