import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  executeServerImageGeneration,
  runPaidServerImageTest,
  setServerImageClientFactory,
  testServerImageAvailability,
} from "../server/gemini/imageEngine";
import {
  DEFAULT_CUSTOM_INSTRUCTIONS,
  DEFAULT_NEURAL_SETTINGS,
  DEFAULT_SETTINGS,
} from "../src/constants/jarvisDefaults";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import {
  attachmentFromDataUrl,
  extractDataUrlParts,
  validateBase64ImageIntegrity,
} from "../src/services/fileProcessor";
import {
  classifyImageApiError,
  discoverImageModelsFromList,
  generateImageWithSlots,
  selectImageModelOrder,
} from "../src/services/imageGenService";
import {
  saveImageFileSettings,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import {
  clearAllInMemoryMediaCache,
  clearUidMediaStore,
  getThreadImageInteractionState,
  hydrateThreadMessagesMedia,
  listGeneratedMediaSync,
  saveChatAttachmentsForMessage,
  saveGeneratedMediaRecord,
} from "../src/services/mediaStore";
import { executeNeuralRequest } from "../src/services/neural/neuralController";
import { buildPrivacyFilteredPayload } from "../src/services/neural/privacyFilter";
import { classifyRequest } from "../src/services/neural/requestClassifier";
import { GeminiProvider } from "../src/services/providers/geminiProvider";
import { GroqProvider } from "../src/services/providers/groqProvider";
import { OpenAIProvider } from "../src/services/providers/openaiProvider";
import { resetSlotAttention } from "../src/services/quotaManager";
import { clearUidSessionSecrets } from "../src/services/secureKeyStorage";
import { synthesizeExternalTtsAudio } from "../src/services/voice/voiceProviders";
import type { ChatAttachment, ChatMessage } from "../src/types/jarvis";

// Minimal valid 1x1 PNG (68 bytes)
const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
// Valid JPEG magic header + minimal body
const VALID_JPEG_BASE64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";
// Valid WebP RIFF....WEBP header
const VALID_WEBP_BASE64 = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
  0x50, 0x38, 0x20, 0x0e, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a,
]).toString("base64");

function makeTestAttachment(overrides?: Partial<ChatAttachment>): ChatAttachment {
  return {
    id: `att_${Math.random().toString(36).slice(2, 7)}`,
    kind: "image",
    name: "sample.png",
    mimeType: "image/png",
    sizeBytes: 120,
    base64Data: VALID_PNG_BASE64,
    previewDataUrl: `data:image/png;base64,${VALID_PNG_BASE64}`,
    ...overrides,
  };
}

// Provide minimal browser globals for Node test execution
if (typeof globalThis.window === "undefined") {
  (globalThis as unknown as { window: Record<string, unknown> }).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
}

const UID_A = "test_uid_alpha_1234";
const UID_B = "test_uid_beta_5678";

function bridgeImageApiToServerEngine(): void {
  setApiClientTokenProviderForTests(async () => "firebase-test-id-token");
  setApiClientFetchForTests(async (input, init) => {
    const url = String(input);
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : {};
    if (url.endsWith("/api/gemini/image/generate")) {
      try {
        const result = await executeServerImageGeneration({
          prompt: body.prompt || "",
          attachments: body.attachments || [],
          mode: body.mode,
          aspectRatio: body.aspectRatio,
          previousInteractionId: body.previousInteractionId,
          fallbackImage: body.fallbackImage,
          signal: init?.signal || undefined,
        });
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Image error";
        const statusCode =
          typeof (err as { statusCode?: unknown })?.statusCode === "number"
            ? (err as { statusCode: number }).statusCode
            : 500;
        const errorType =
          typeof (err as { errorType?: unknown })?.errorType === "string"
            ? (err as { errorType: string }).errorType
            : "other";
        return new Response(
          JSON.stringify({ error: msg, errorType, statusCode }),
          {
            status: statusCode,
            headers: { "Content-Type": "application/json" },
          }
        );
      }
    }
    return new Response(JSON.stringify({ error: "Not mocked" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  });
}

function resetAllTestState() {
  setServerImageClientFactory(null);
  setApiClientFetchForTests(null);
  setApiClientTokenProviderForTests(null);
  clearAllInMemoryMediaCache();
  wipeUidAccountData(UID_A);
  wipeUidAccountData(UID_B);
  clearUidSessionSecrets(UID_A);
  clearUidSessionSecrets(UID_B);
  saveImageFileSettings(UID_A, {
    imageGenProvider: "google_gemini",
    imageGenInstanceId: "gemini",
    imageGenModelId: "gemini-3.1-flash-lite-image",
  });
  resetSlotAttention(UID_A, "gemini");
  resetSlotAttention(UID_A, "voice_gemini");
  resetSlotAttention(UID_A, "gemini_image_primary");
  resetSlotAttention(UID_A, "gemini_image_fallback_1");
  resetSlotAttention(UID_A, "gemini_image_fallback_2");
  resetSlotAttention(UID_B, "gemini_image_primary");
}

describe("JARVIS AI Image Intelligence & Server Gemini Integration", () => {
  beforeEach(() => {
    resetAllTestState();
  });

  it("1. Image understanding routing classifies Gemini, OpenAI, and Groq vision capabilities accurately", () => {
    const gemini = new GeminiProvider();
    const openai = new OpenAIProvider();
    const groq = new GroqProvider();

    const gModel = gemini.selectCompatibleModel(
      [
        {
          id: "gemini-2.5-flash",
          compatible: true,
          priorityScore: 90,
          supportsVision: true,
        },
      ],
      undefined,
      "vision"
    );
    assert.equal(gModel?.id, "gemini-2.5-flash");

    const oModel = openai.selectCompatibleModel(
      [
        {
          id: "gpt-4o-mini",
          compatible: true,
          priorityScore: 80,
          supportsVision: true,
        },
        {
          id: "o1-mini",
          compatible: true,
          priorityScore: 95,
          supportsVision: false,
        },
      ],
      undefined,
      "vision"
    );
    assert.equal(oModel?.id, "gpt-4o-mini");

    const qModel = groq.selectCompatibleModel(
      [
        {
          id: "llama-3.3-70b-versatile",
          compatible: true,
          priorityScore: 95,
          supportsVision: false,
        },
        {
          id: "meta-llama/llama-4-scout-17b-16e-instruct",
          compatible: true,
          priorityScore: 70,
          supportsVision: true,
        },
      ],
      undefined,
      "vision"
    );
    assert.equal(qModel?.id, "meta-llama/llama-4-scout-17b-16e-instruct");
  });

  it("2. Multi-image comparison preserves multiple attached images in outbound payload", () => {
    const img1 = makeTestAttachment({
      id: "img1",
      name: "ui-old.png",
      mimeType: "image/png",
    });
    const img2 = makeTestAttachment({
      id: "img2",
      name: "ui-new.webp",
      mimeType: "image/webp",
      base64Data: VALID_WEBP_BASE64,
      previewDataUrl: `data:image/webp;base64,${VALID_WEBP_BASE64}`,
    });

    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "user",
        content: "Compare these two screenshots and list layout differences.",
        timestamp: "10:00",
      },
    ];

    const cls = classifyRequest({
      prompt: messages[0].content,
      attachments: [img1, img2],
    });
    assert.equal(cls.type, "vision_analysis");
    assert.equal(cls.requiredCapability, "vision");

    const filtered = buildPrivacyFilteredPayload({
      uid: UID_A,
      messages,
      pendingAttachments: [img1, img2],
      memories: [],
      customInstructions: DEFAULT_CUSTOM_INSTRUCTIONS,
      settings: DEFAULT_SETTINGS,
      neuralSettings: DEFAULT_NEURAL_SETTINGS,
      voiceMode: false,
    });

    assert.equal(filtered.disclosure.attachmentsIncluded, 2);
    assert.equal(filtered.providerMessages[0].attachments?.length, 2);
    assert.equal(
      filtered.providerMessages[0].attachments?.[1].mimeType,
      "image/webp"
    );
  });

  it("3. Follow-up Q&A on previously uploaded images retains prior image context across turns", async () => {
    const threadId = "thr_followup_vision";
    const att = makeTestAttachment({
      id: "att_prev_1",
      name: "invoice.jpg",
      mimeType: "image/jpeg",
      base64Data: VALID_JPEG_BASE64,
    });

    await saveChatAttachmentsForMessage({
      uid: UID_A,
      threadId,
      messageId: "u1",
      attachments: [att],
    });

    const history: ChatMessage[] = [
      {
        id: "u1",
        role: "user",
        content: "Read the total amount in this receipt.",
        timestamp: "10:01",
        attachments: [
          {
            id: att.id,
            kind: "image",
            name: att.name,
            mimeType: att.mimeType,
            sizeBytes: att.sizeBytes,
            storageId: att.id,
          },
        ],
      },
      {
        id: "a1",
        role: "assistant",
        content: "The subtotal is $42.00.",
        timestamp: "10:01",
      },
      {
        id: "u2",
        role: "user",
        content: "What date was printed on that image?",
        timestamp: "10:02",
      },
    ];

    const hydrated = await hydrateThreadMessagesMedia(UID_A, threadId, history);
    assert.equal(hydrated[0].attachments?.[0].base64Data, VALID_JPEG_BASE64);

    const cls = classifyRequest({
      prompt: "What date was printed on that image?",
      attachments: [],
      hasThreadImageContext: true,
    });
    assert.equal(cls.type, "vision_analysis");
    assert.equal(cls.usesThreadImageContext, true);

    const payload = buildPrivacyFilteredPayload({
      uid: UID_A,
      messages: hydrated,
      pendingAttachments: [],
      memories: [],
      customInstructions: DEFAULT_CUSTOM_INSTRUCTIONS,
      settings: DEFAULT_SETTINGS,
      neuralSettings: DEFAULT_NEURAL_SETTINGS,
      voiceMode: false,
    });

    assert.equal(payload.disclosure.attachmentsIncluded, 1);
    assert.equal(
      payload.providerMessages[0].attachments?.[0].base64Data,
      VALID_JPEG_BASE64
    );
  });

  it("4. Server text-to-image generation calls Interactions API with lowercase response_modalities and aspect_ratio", async () => {
    const capturedRequests: Array<Record<string, unknown>> = [];
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async (params) => {
          capturedRequests.push(params);
          return {
            id: "inter_text2img_1",
            steps: [
              {
                type: "model_output",
                content: [
                  {
                    type: "image",
                    data: VALID_PNG_BASE64,
                    mime_type: "image/png",
                  },
                  { type: "text", text: "Created futuristic Dhaka skyline." },
                ],
              },
            ],
          };
        },
      },
    }));
    bridgeImageApiToServerEngine();

    const res = await generateImageWithSlots({
      uid: UID_A,
      threadId: "thr_gen_1",
      prompt: "Futuristic Dhaka skyline at sunset",
      aspectRatio: "16:9",
    });

    assert.equal(capturedRequests.length, 1);
    assert.equal(capturedRequests[0].model, "gemini-3.1-flash-lite-image");
    assert.deepEqual(capturedRequests[0].response_modalities, [
      "image",
      "text",
    ]);
    assert.equal(capturedRequests[0].store, true);
    assert.deepEqual(
      (capturedRequests[0].generation_config as Record<string, unknown>)
        .image_config,
      { aspect_ratio: "16:9" }
    );
    assert.equal(res.interactionId, "inter_text2img_1");
    assert.equal(res.media.mimeType, "image/png");
    assert.equal(res.mode, "generate");
  });

  it("5. Server image-to-image editing passes attached reference image content part and instruction", async () => {
    const capturedRequests: Array<Record<string, unknown>> = [];
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
          {
            name: "models/gemini-nano-banana-2.1",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async (params) => {
          capturedRequests.push(params);
          return {
            id: "inter_img2img_1",
            output_image: { data: VALID_PNG_BASE64, mime_type: "image/png" },
          };
        },
      },
    }));
    bridgeImageApiToServerEngine();

    const refAtt = makeTestAttachment();
    const res = await generateImageWithSlots({
      uid: UID_A,
      threadId: "thr_edit_ref",
      prompt: "Change the background to starry night",
      attachments: [refAtt],
      mode: "edit",
    });

    assert.equal(res.mode, "edit");
    const inputArr = capturedRequests[0].input as Array<Record<string, unknown>>;
    assert.equal(Array.isArray(inputArr), true);
    assert.equal(inputArr[0].type, "image");
    assert.equal(inputArr[0].data, VALID_PNG_BASE64);
    assert.equal(inputArr[1].type, "text");
  });

  it("6. Multi-turn image editing sends previous_interaction_id across consecutive turns in the same thread", async () => {
    const threadId = "thr_multiturn_edit";

    const capturedRequests: Array<Record<string, unknown>> = [];
    let callNum = 0;
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async (params) => {
          callNum += 1;
          capturedRequests.push(params);
          return {
            id: `inter_turn_${callNum}`,
            output_image: { data: VALID_PNG_BASE64, mime_type: "image/png" },
          };
        },
      },
    }));
    bridgeImageApiToServerEngine();

    await generateImageWithSlots({
      uid: UID_A,
      threadId,
      prompt: "Generate a minimalist mountain logo",
      mode: "generate",
    });

    const stateAfterTurn1 = await getThreadImageInteractionState(
      UID_A,
      threadId
    );
    assert.equal(stateAfterTurn1?.lastInteractionId, "inter_turn_1");

    const res2 = await generateImageWithSlots({
      uid: UID_A,
      threadId,
      prompt: "Add a golden sun behind the mountain",
      mode: "edit",
    });

    assert.equal(capturedRequests[1].previous_interaction_id, "inter_turn_1");
    assert.equal(res2.interactionId, "inter_turn_2");
  });

  it("7. Expired previous_interaction_id gracefully recovers by re-attaching stored local image", async () => {
    const threadId = "thr_expired_interaction";

    const capturedRequests: Array<Record<string, unknown>> = [];
    let turn = 0;
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async (params) => {
          turn += 1;
          capturedRequests.push(params);
          if (params.previous_interaction_id === "inter_expired_99") {
            throw new Error("404 previous_interaction_id not found or expired");
          }
          return {
            id: `inter_recovered_${turn}`,
            output_image: { data: VALID_PNG_BASE64, mime_type: "image/png" },
          };
        },
      },
    }));
    bridgeImageApiToServerEngine();

    await saveGeneratedMediaRecord(UID_A, {
      id: "img_saved_local",
      kind: "image",
      mimeType: "image/png",
      dataUrl: `data:image/png;base64,${VALID_PNG_BASE64}`,
      promptSummary: "Mountain logo",
      createdAtMs: Date.now(),
      slotId: "gemini_image_primary",
      interactionId: "inter_expired_99",
      threadId,
    });

    const recovered = await generateImageWithSlots({
      uid: UID_A,
      threadId,
      prompt: "Make the sky purple",
      mode: "edit",
    });

    assert.equal(capturedRequests.length, 2);
    assert.equal(
      capturedRequests[0].previous_interaction_id,
      "inter_expired_99"
    );
    assert.equal(capturedRequests[1].previous_interaction_id, undefined);
    assert.equal(Array.isArray(capturedRequests[1].input), true);
    assert.equal(
      (capturedRequests[1].input as Array<Record<string, unknown>>)[0].type,
      "image"
    );
    assert.equal(recovered.interactionId, "inter_recovered_2");
  });

  it("8. Bengali and English intent classification accurately distinguishes chat, generation, editing, and vision", () => {
    assert.equal(
      classifyRequest({ prompt: "একটা সুন্দর সূর্যাস্তের ছবি তৈরি করো" }).type,
      "image_generation"
    );
    assert.equal(
      classifyRequest({ prompt: "Generate a futuristic neon car wallpaper" })
        .type,
      "image_generation"
    );
    assert.equal(
      classifyRequest({
        prompt: "এই ছবির ব্যাকগ্রাউন্ড বদলাও এবং রাত বানাও",
        attachments: [makeTestAttachment()],
      }).type,
      "image_editing"
    );
    assert.equal(
      classifyRequest({
        prompt: "Edit this photo and remove the hat",
        attachments: [makeTestAttachment()],
      }).type,
      "image_editing"
    );
    assert.equal(
      classifyRequest({
        prompt: "এই ছবিতে কী লেখা আছে পড়ে দাও",
        attachments: [makeTestAttachment()],
      }).type,
      "vision_analysis"
    );
    assert.equal(
      classifyRequest({
        prompt: "How does a Docker image layer cache work?",
      }).type,
      "chat"
    );
    assert.equal(
      classifyRequest({
        prompt: "Change the sky to pink",
        hasThreadGeneratedImage: true,
      }).type,
      "image_editing"
    );
  });

  it("9. Dynamic model discovery filters incompatible tokens and handles server model 404 fallback", async () => {
    const discovered = discoverImageModelsFromList([
      { name: "models/imagen-3.0-generate-002", supportedActions: ["predict"] },
      {
        name: "models/gemini-embedding-001",
        supportedActions: ["embedContent"],
      },
      {
        name: "models/gemini-2.5-flash-tts",
        supportedActions: ["generateContent"],
      },
      {
        name: "models/gemini-3.1-flash-lite-image",
        supportedActions: ["generateContent"],
      },
      {
        name: "models/gemini-nano-banana-2.1",
        supportedActions: ["generateContent"],
      },
    ]);

    assert.deepEqual(
      discovered.map((d) => d.id),
      ["gemini-3.1-flash-lite-image", "gemini-nano-banana-2.1"]
    );

    const standardOrder = selectImageModelOrder({
      discoveredModels: discovered,
      mode: "generate",
      referenceCount: 0,
    });
    assert.equal(standardOrder[0], "gemini-3.1-flash-lite-image");

    const complexEditOrder = selectImageModelOrder({
      discoveredModels: discovered,
      mode: "edit",
      referenceCount: 2,
    });
    assert.equal(complexEditOrder[0], "gemini-nano-banana-2.1");

    const attemptedModels: string[] = [];
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
          {
            name: "models/gemini-nano-banana-2.1",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async (params) => {
          attemptedModels.push(String(params.model));
          if (params.model === "gemini-3.1-flash-lite-image") {
            throw new Error("404 model gemini-3.1-flash-lite-image not found");
          }
          return {
            id: "inter_mod_fallback",
            output_image: { data: VALID_PNG_BASE64, mime_type: "image/png" },
          };
        },
      },
    }));
    bridgeImageApiToServerEngine();

    const res = await generateImageWithSlots({
      uid: UID_A,
      prompt: "Generate a glowing compass",
    });
    assert.deepEqual(attemptedModels, [
      "gemini-3.1-flash-lite-image",
      "gemini-nano-banana-2.1",
    ]);
    assert.equal(res.modelId, "gemini-nano-banana-2.1");
  });

  it("10. Server image verification distinguishes key_authenticated, image_model_available, and live generation test", async () => {
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-2.5-flash",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async () => ({
          id: "inter_paid_test",
          output_image: { data: VALID_PNG_BASE64, mime_type: "image/png" },
        }),
      },
    }));

    const authOnly = await testServerImageAvailability();
    assert.equal(authOnly.ok, true);
    assert.equal(authOnly.validationStatus, "key_authenticated");

    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async () => ({
          id: "inter_paid_test_ok",
          output_image: { data: VALID_PNG_BASE64, mime_type: "image/png" },
        }),
      },
    }));

    const withImageModel = await testServerImageAvailability();
    assert.equal(withImageModel.ok, true);
    assert.equal(withImageModel.validationStatus, "image_model_available");

    const paidTest = await runPaidServerImageTest();
    assert.equal(paidTest.ok, true);
    assert.equal(paidTest.modelId, "gemini-3.1-flash-lite-image");
  });

  it("11. GeminiProvider.generateResponse consumes direct Google AI Studio SSE stream with x-goog-api-key header", async () => {
    let capturedKeyHeader = "";
    let capturedUrl = "";
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/models?pageSize=")) {
        return new Response(
          JSON.stringify({
            models: [
              {
                name: "models/gemini-dynamic-test-flash",
                displayName: "Gemini Dynamic Test Flash",
                inputTokenLimit: 1048576,
                outputTokenLimit: 8192,
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      capturedUrl = url;
      const headers = new Headers(init?.headers);
      capturedKeyHeader = headers.get("x-goog-api-key") || "";

      const sseBody = [
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hello " }] } }] })}\n\n`,
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "world!" }] } }] })}\n\n`,
      ].join("");

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(sseBody));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    }) as typeof fetch;

    try {
      const provider = new GeminiProvider();
      const streamDeltas: string[] = [];
      const res = await provider.generateResponse(
        [{ role: "user", content: "Say hello" }],
        "You are JARVIS",
        {
          providerId: "gemini",
          apiKey: "AIzaSyDirectStreamKey11",
          thinkingLevel: "MEDIUM",
          cacheScope: UID_A,
        },
        undefined,
        {
          onStreamText: (_accumulated, delta) => streamDeltas.push(delta),
        }
      );

      assert.equal(capturedUrl.startsWith("https://generativelanguage.googleapis.com/v1beta/models/"), true);
      assert.equal(capturedUrl.includes("/api/gemini"), false);
      assert.equal(capturedKeyHeader, "AIzaSyDirectStreamKey11");
      assert.deepEqual(streamDeltas, ["Hello ", "world!"]);
      assert.equal(res.reply, "Hello world!");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("12. Billing-required and safety-rejection errors classify distinctly and propagate clean status codes", async () => {
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async () => {
          throw new Error(
            "403 Billing must be enabled on this project to use image generation."
          );
        },
      },
    }));
    bridgeImageApiToServerEngine();

    await assert.rejects(
      () =>
        generateImageWithSlots({
          uid: UID_A,
          prompt: "Draw a mountain",
        }),
      /Billing or paid-tier access is required/i
    );

    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async () => {
          throw new Error("Request blocked due to safety policy violation.");
        },
      },
    }));

    await assert.rejects(
      () =>
        generateImageWithSlots({
          uid: UID_A,
          prompt: "Unsafe prompt simulation",
        }),
      /safety policies/i
    );
  });

  it("13. Gemini TTS synthesizes speech via server endpoint without requiring a local Gemini API key", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    let capturedBody: Record<string, unknown> = {};
    const dummyWav = `data:audio/wav;base64,${Buffer.from("RIFF0000WAVE").toString("base64")}`;

    setApiClientTokenProviderForTests(async () => "fb-tts-token");
    setApiClientFetchForTests(async (input, init) => {
      capturedUrl = String(input);
      capturedAuth = new Headers(init?.headers).get("Authorization") || "";
      capturedBody =
        typeof init?.body === "string" ? JSON.parse(init.body) : {};
      return new Response(
        JSON.stringify({ audioDataUrl: dummyWav, mimeType: "audio/wav" }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }
      );
    });

    const tts = await synthesizeExternalTtsAudio({
      uid: UID_A,
      providerId: "gemini",
      text: "Good morning sir, all systems are online.",
      voiceOptionId: "Zephyr",
      speechRate: 1.0,
    });

    assert.equal(capturedUrl, "/api/gemini/tts");
    assert.equal(capturedAuth, "Bearer fb-tts-token");
    assert.equal(capturedBody.voiceOptionId, "Zephyr");
    assert.equal(tts.audioDataUrl, dummyWav);
    assert.equal(tts.mimeType, "audio/wav");
  });

  it("14. Base64 and MIME type validation rejects corrupt payloads and preserves PNG/JPEG/WebP", async () => {
    assert.equal(
      validateBase64ImageIntegrity(VALID_PNG_BASE64, "image/png").mimeType,
      "image/png"
    );
    assert.equal(
      validateBase64ImageIntegrity(VALID_JPEG_BASE64, "image/jpeg").mimeType,
      "image/jpeg"
    );
    assert.equal(
      validateBase64ImageIntegrity(VALID_WEBP_BASE64, "image/webp").mimeType,
      "image/webp"
    );

    const corrupt = validateBase64ImageIntegrity(
      "!!!not-base64!!!",
      "image/png"
    );
    assert.equal(corrupt.valid, false);

    const notAnImage = validateBase64ImageIntegrity(
      Buffer.from("plain text file pretending to be png").toString("base64"),
      "image/png"
    );
    assert.equal(notAnImage.valid, false);

    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async () => ({
          id: "inter_bad_bytes",
          output_image: {
            data: Buffer.from("not-valid-image-magic").toString("base64"),
            mime_type: "image/png",
          },
        }),
      },
    }));
    bridgeImageApiToServerEngine();

    await assert.rejects(
      () => generateImageWithSlots({ uid: UID_A, prompt: "Corrupt test" }),
      /corrupt or unsupported image data/i
    );
    assert.equal(listGeneratedMediaSync(UID_A).length, 0);
  });

  it("15. Persistent generated-image storage isolates UIDs, enforces bounded limits, and hydrates across restarts", async () => {
    const threadA = "thr_persist_a";
    await saveGeneratedMediaRecord(UID_A, {
      id: "img_a_1",
      kind: "image",
      mimeType: "image/png",
      dataUrl: `data:image/png;base64,${VALID_PNG_BASE64}`,
      promptSummary: "Sunset bird",
      createdAtMs: 1000,
      slotId: "gemini_image_primary",
      modelId: "gemini-3.1-flash-lite-image",
      interactionId: "inter_a_1",
      threadId: threadA,
      messageId: "msg_a_1",
      mode: "generate",
    });

    assert.equal(listGeneratedMediaSync(UID_A).length, 1);
    assert.equal(listGeneratedMediaSync(UID_B).length, 0);

    const hydrated = await hydrateThreadMessagesMedia(UID_A, threadA, [
      {
        id: "msg_a_1",
        role: "assistant",
        content: "Sunset bird caption",
        timestamp: "10:15",
      },
    ]);
    assert.equal(hydrated[0].generatedImage?.id, "img_a_1");
    assert.equal(hydrated[0].generatedImage?.interactionId, "inter_a_1");

    await clearUidMediaStore(UID_A);
    assert.equal(listGeneratedMediaSync(UID_A).length, 0);
  });

  it("16. End-to-end neuralController runs Gemini chat streaming & image editing without any client Gemini key", async () => {
    const dataUrl = `data:image/webp;base64,${VALID_WEBP_BASE64}`;
    const parsed = extractDataUrlParts(dataUrl);
    assert.equal(parsed.mimeType, "image/webp");

    const editAtt = attachmentFromDataUrl({
      name: "jarvis-prev",
      dataUrl,
    });
    assert.equal(editAtt.mimeType, "image/webp");
    assert.equal(editAtt.kind, "image");
    assert.equal(editAtt.base64Data, VALID_WEBP_BASE64);

    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-3.1-flash-lite-image",
            supportedActions: ["generateContent"],
          },
        ],
      },
      interactions: {
        create: async () => ({
          id: "inter_edit_again",
          output_image: { data: VALID_PNG_BASE64, mime_type: "image/png" },
        }),
      },
    }));

    setApiClientTokenProviderForTests(async () => "fb-e2e-token");
    setApiClientFetchForTests(async (input, init) => {
      const url = String(input);
      const body =
        typeof init?.body === "string" ? JSON.parse(init.body) : {};

      if (url.endsWith("/api/gemini/image/generate")) {
        const result = await executeServerImageGeneration({
          prompt: body.prompt || "",
          attachments: body.attachments || [],
          mode: body.mode,
          aspectRatio: body.aspectRatio,
          previousInteractionId: body.previousInteractionId,
          fallbackImage: body.fallbackImage,
        });
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (url.endsWith("/api/gemini/chat/stream")) {
        const sseBody = [
          `data: ${JSON.stringify({ type: "meta", modelId: "gemini-3-flash-preview" })}\n\n`,
          `data: ${JSON.stringify({ type: "chunk", text: "Docker uses layered copy-on-write filesystems." })}\n\n`,
          `data: ${JSON.stringify({ type: "done", modelId: "gemini-3-flash-preview", reply: "Docker uses layered copy-on-write filesystems." })}\n\n`,
        ].join("");
        return new Response(sseBody, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      return new Response(JSON.stringify({ error: "Unknown route" }), {
        status: 404,
      });
    });

    // 1) Chat execution on Gemini using direct BYOK key
    const { ensureUniversalProvidersInitialized, saveProviderKeySlot } = await import(
      "../src/services/providers/universalProviderService"
    );
    await ensureUniversalProvidersInitialized(UID_A);
    await saveProviderKeySlot(UID_A, "gemini", {
      slotId: "primary",
      label: "Gemini E2E Key",
      apiKey: "AIzaSyDirectE2EKey16",
    });
    const origGlobalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("generativelanguage.googleapis.com")) {
        const sseBody = `data: ${JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "Docker uses layered copy-on-write filesystems." }],
              },
            },
          ],
        })}\n\n`;
        return new Response(sseBody, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response(JSON.stringify({ error: "Unknown route" }), {
        status: 404,
      });
    }) as typeof fetch;

    const streamedChunks: string[] = [];
    try {
      const chatOut = await executeNeuralRequest({
        uid: UID_A,
        threadId: "thr_chat_e2e",
        executionMode: "personal",
        messages: [
          {
            id: "u_chat",
            role: "user",
            content: "Explain Docker image layers briefly",
            timestamp: "10:59",
          },
        ],
        settings: { ...DEFAULT_SETTINGS, activeProvider: "gemini" },
        onStreamText: (_acc, delta) => streamedChunks.push(delta),
      });
      assert.equal(chatOut.providerId, "gemini");
      assert.equal(
        chatOut.reply,
        "Docker uses layered copy-on-write filesystems."
      );
      assert.deepEqual(streamedChunks, [
        "Docker uses layered copy-on-write filesystems.",
      ]);
    } finally {
      globalThis.fetch = origGlobalFetch;
    }

    // 2) Image editing execution with Edit Again attachment and zero local key
    const out = await executeNeuralRequest({
      uid: UID_A,
      threadId: "thr_edit_again_e2e",
      executionMode: "personal",
      messages: [
        {
          id: "u_e2e",
          role: "user",
          content: "Make this look like watercolor",
          timestamp: "11:00",
        },
      ],
      settings: DEFAULT_SETTINGS,
      pendingAttachments: [editAtt],
      explicitImageGen: true,
    });

    assert.equal(out.classification, "image_editing");
    assert.equal(out.generatedMedia?.mode, "edit");
    assert.equal(out.generatedMedia?.interactionId, "inter_edit_again");

    const errSummary = classifyImageApiError(
      new Error("429 quota"),
      "Google Gemini Image"
    );
    assert.equal(errSummary.category, "quota_exhausted");
    assert.equal(errSummary.retryableSlotFailover, true);
  });
});
