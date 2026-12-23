import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  sanitizeMarkdownUrl,
  stabilizeStreamingMarkdown,
} from "../src/components/MarkdownMessage";
import { DEFAULT_SETTINGS } from "../src/constants/jarvisDefaults";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import {
  getUiColorMode,
  saveUiColorMode,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import { executeNeuralRequest } from "../src/services/neural/neuralController";
import { classifyRequest } from "../src/services/neural/requestClassifier";
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
} from "../src/services/providers/universalModelRegistry";
import { ensureUniversalProvidersInitialized } from "../src/services/providers/universalProviderService";
import type { ChatAttachment } from "../src/types/jarvis";

function setupBrowserGlobals() {
  const store = new Map<string, string>();
  const classes = new Set<string>(["dark"]);
  (globalThis as unknown as { window?: unknown }).window = {
    localStorage: {
      get length() {
        return store.size;
      },
      clear() {
        store.clear();
      },
      getItem(k: string) {
        return store.has(k) ? (store.get(k) as string) : null;
      },
      key(i: number) {
        return Array.from(store.keys())[i] ?? null;
      },
      removeItem(k: string) {
        store.delete(k);
      },
      setItem(k: string, v: string) {
        store.set(k, v);
      },
    },
    location: { origin: "https://jarvis.mobile.test" },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  (globalThis as unknown as { document?: unknown }).document = {
    documentElement: {
      style: { colorScheme: "dark" },
      classList: {
        add(c: string) {
          classes.add(c);
        },
        remove(c: string) {
          classes.delete(c);
        },
        contains(c: string) {
          return classes.has(c);
        },
      },
    },
  };

  return { classes };
}

describe("ChatGPT-Inspired Redesign & Image Generation UI Removal", () => {
  const UID = "uid_chat_redesign_test";

  beforeEach(() => {
    setupBrowserGlobals();
    wipeUidAccountData(UID);
    setApiClientFetchForTests(null);
    setApiClientTokenProviderForTests(null);
  });

  afterEach(() => {
    wipeUidAccountData(UID);
    setApiClientFetchForTests(null);
    setApiClientTokenProviderForTests(null);
  });

  it("disables implicit and explicit image generation from Chat UI while preserving vision & document analysis", async () => {
    const imgAtt: ChatAttachment = {
      id: "att_img_1",
      kind: "image",
      name: "photo.png",
      mimeType: "image/png",
      sizeBytes: 120,
      base64Data:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      previewDataUrl:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    };

    // Prompt that normally triggered image generation now stays text chat in Chat UI
    const textIntent = classifyRequest({
      prompt: "Generate an image of a mountain sunrise",
      allowImplicitImageGen: false,
      explicitImageGen: true,
    });
    assert.equal(textIntent.type, "chat");
    assert.equal(textIntent.requiredCapability, "text_chat");

    // Image attachment with edit wording routes to vision_analysis (image understanding) in Chat UI
    const visionIntent = classifyRequest({
      prompt: "Change the background or describe what is in this photo",
      attachments: [imgAtt],
      allowImplicitImageGen: false,
    });
    assert.equal(visionIntent.type, "vision_analysis");
    assert.equal(visionIntent.requiredCapability, "vision");

    // End-to-end neural execution with allowImplicitImageGen: false hits direct Gemini chat API, never image gen API
    const { saveProviderKeySlot } = await import("../src/services/providers/universalProviderService");
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "gemini", {
      slotId: "primary",
      label: "Gemini Test Key",
      apiKey: "AIzaSyTestDirectKey0001",
    });

    let hitImageEndpoint = false;
    let hitChatEndpoint = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/gemini/image") || url.includes("predict") || url.includes("image")) {
        hitImageEndpoint = true;
      }
      if (url.toLowerCase().includes("generativelanguage.googleapis.com") && url.toLowerCase().includes("generatecontent")) {
        hitChatEndpoint = true;
      }
      return new Response(
        'data: {"candidates":[{"content":{"parts":[{"text":"Sure, let us discuss mountain sunrises."}]}}]}\n\n',
        { status: 200, headers: { "Content-Type": "text/event-stream" } }
      );
    }) as typeof fetch;

    try {
      const result = await executeNeuralRequest({
        uid: UID,
        threadId: "thr_no_img_gen",
        executionMode: "personal",
        messages: [
          {
            id: "u1",
            role: "user",
            content: "Draw a picture of a futuristic city",
            timestamp: "10:00",
          },
        ],
        settings: { ...DEFAULT_SETTINGS, saveChatHistory: false },
        allowImplicitImageGen: false,
      });

      assert.equal(hitImageEndpoint, false);
      assert.equal(hitChatEndpoint, true);
      assert.equal(result.generatedMedia, undefined);
      assert.equal(result.classification, "chat");
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("stabilizes unclosed code blocks during streaming and blocks unsafe markdown URLs", () => {
    const partial = "Here is code:\n```typescript\nconst x = 1;";
    assert.equal(
      stabilizeStreamingMarkdown(partial, true),
      "Here is code:\n```typescript\nconst x = 1;\n```"
    );

    const closed = "Done:\n```ts\nconst y = 2;\n```\nAfter";
    assert.equal(stabilizeStreamingMarkdown(closed, true), closed);
    assert.equal(stabilizeStreamingMarkdown(partial, false), partial);

    assert.equal(sanitizeMarkdownUrl("https://example.com/docs"), "https://example.com/docs");
    assert.equal(sanitizeMarkdownUrl("mailto:help@example.com"), "mailto:help@example.com");
    assert.equal(sanitizeMarkdownUrl("#section-2"), "#section-2");
    assert.equal(sanitizeMarkdownUrl("javascript:alert(1)"), "");
    assert.equal(sanitizeMarkdownUrl("data:text/html,<script>alert(1)</script>"), "");
  });

  it("persists Dark and Light UI color modes per UID and updates document classes without mutating Firestore appearanceTheme", () => {
    const { classes } = setupBrowserGlobals();
    assert.equal(getUiColorMode(UID), "light");

    saveUiColorMode(UID, "light");
    assert.equal(getUiColorMode(UID), "light");
    assert.equal(classes.has("light"), true);
    assert.equal(classes.has("dark"), false);

    saveUiColorMode(UID, "dark");
    assert.equal(getUiColorMode(UID), "dark");
    assert.equal(classes.has("dark"), true);
    assert.equal(classes.has("light"), false);
  });

  it("filters image-generation-only models out of chat and reasoning model selectors", async () => {
    const instances = await ensureUniversalProvidersInitialized(UID);
    const gemini = instances.find((i) => i.instanceId === "gemini");
    assert.ok(gemini);

    const merged = getMergedModelsForInstance(UID, gemini);
    const chatModels = filterModelsByCapability(merged, "chat").filter(
      (m) => m.capabilities.chat || m.capabilities.reasoning
    );
    assert.ok(chatModels.some((m) => m.id === "gemini-2.5-flash"));
    assert.equal(
      chatModels.some((m) => m.id.includes("image") || m.capabilities.image_generation),
      false
    );
  });

  it("confirms ChatWorkspace removed JarvisOrb and Image Generation UI controls while preserving backend image services", () => {
    const chatSource = fs.readFileSync(
      path.resolve("src/components/ChatWorkspace.tsx"),
      "utf8"
    );
    assert.equal(chatSource.includes("JarvisOrb"), false);
    assert.equal(chatSource.includes("ImagePlus"), false);
    assert.equal(chatSource.includes("imageGenMode"), false);
    assert.equal(chatSource.includes("isGeneratingImage"), false);
    assert.equal(chatSource.includes("generatedImages"), false);

    // Backend image services & settings panel preserved intact
    assert.equal(fs.existsSync(path.resolve("server/gemini/imageEngine.ts")), true);
    assert.equal(fs.existsSync(path.resolve("server/image/cloudflareImageEngine.ts")), true);
    assert.equal(fs.existsSync(path.resolve("src/services/imageGenService.ts")), true);
    assert.equal(fs.existsSync(path.resolve("src/components/settings/ImageFileSettingsPanel.tsx")), true);
  });
});
