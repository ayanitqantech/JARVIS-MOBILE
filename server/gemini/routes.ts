import { Router, type Response } from "express";
import type { AuthenticatedRequest } from "../auth/firebaseAdminAuth";
import { requireAuthorizedFirebaseUser } from "../auth/firebaseAdminAuth";
import type { ImageAspectRatio, RequestCapability } from "../../src/types/jarvis";
import type {
  ProviderChatMessage,
  ThinkingDepth,
} from "../../src/services/providers/types";
import {
  discoverServerGeminiModels,
  generateServerGeminiChat,
  generateServerGeminiChatStream,
  testServerGeminiConnection,
} from "./chatEngine";
import {
  classifyServerGeminiError,
  isServerGeminiConfigured,
  ServerGeminiError,
} from "./geminiClient";
import {
  executeServerImageGeneration,
  getServerImageStatus,
  runPaidServerImageTest,
  testServerImageAvailability,
} from "./imageEngine";
import { synthesizeServerGeminiTts, testServerGeminiVoice } from "./ttsEngine";

const VALID_ASPECT_RATIOS: ReadonlySet<string> = new Set([
  "1:1",
  "3:4",
  "4:3",
  "9:16",
  "16:9",
]);

function createRequestAbortSignal(req: AuthenticatedRequest): AbortController {
  const controller = new AbortController();
  req.on("close", () => {
    if (!req.readableEnded && !req.complete) {
      controller.abort();
    }
  });
  return controller;
}

function sendRouteError(res: Response, err: unknown, fallback: string): void {
  if (err instanceof DOMException && err.name === "AbortError") {
    if (!res.headersSent) {
      res.status(499).json({ error: "Request cancelled.", errorType: "network" });
    }
    return;
  }
  const clean = classifyServerGeminiError(err, fallback);
  if (!res.headersSent) {
    res.status(clean.statusCode || 500).json({
      error: clean.message,
      errorType: clean.errorType,
      statusCode: clean.statusCode,
    });
  }
}

export function createGeminiRouter(): Router {
  const router = Router();
  router.use(requireAuthorizedFirebaseUser);

  router.get("/status", (_req, res) => {
    res.json({
      configured: isServerGeminiConfigured(),
      provider: "gemini",
      mode: "server_managed",
    });
  });

  router.get("/models", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    try {
      const models = await discoverServerGeminiModels({
        forceRefresh,
        signal: ctrl.signal,
      });
      res.json({ models });
    } catch (err) {
      sendRouteError(res, err, "Failed to list Gemini models.");
    }
  });

  router.post("/test", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const result = await testServerGeminiConnection(ctrl.signal);
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Gemini connection test failed.");
    }
  });

  router.post("/chat", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const body = (req.body || {}) as {
        messages?: ProviderChatMessage[];
        systemInstruction?: string;
        thinkingLevel?: ThinkingDepth;
        requiredCapability?: RequestCapability;
        preferredModelId?: string;
      };
      if (!Array.isArray(body.messages) || body.messages.length === 0) {
        res.status(400).json({
          error: "Messages array is required.",
          errorType: "unsupported",
        });
        return;
      }

      const result = await generateServerGeminiChat({
        messages: body.messages,
        systemInstruction:
          typeof body.systemInstruction === "string"
            ? body.systemInstruction
            : "You are JARVIS, a helpful AI assistant.",
        thinkingLevel: body.thinkingLevel,
        requiredCapability: body.requiredCapability,
        preferredModelId:
          typeof body.preferredModelId === "string"
            ? body.preferredModelId
            : undefined,
        signal: ctrl.signal,
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Gemini chat generation failed.");
    }
  });

  router.post("/chat/stream", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const body = (req.body || {}) as {
      messages?: ProviderChatMessage[];
      systemInstruction?: string;
      thinkingLevel?: ThinkingDepth;
      requiredCapability?: RequestCapability;
      preferredModelId?: string;
    };
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      res.status(400).json({
        error: "Messages array is required.",
        errorType: "unsupported",
      });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const writeEvent = (payload: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    try {
      const result = await generateServerGeminiChatStream({
        messages: body.messages,
        systemInstruction:
          typeof body.systemInstruction === "string"
            ? body.systemInstruction
            : "You are JARVIS, a helpful AI assistant.",
        thinkingLevel: body.thinkingLevel,
        requiredCapability: body.requiredCapability,
        preferredModelId:
          typeof body.preferredModelId === "string"
            ? body.preferredModelId
            : undefined,
        signal: ctrl.signal,
        onMeta: (modelId) => {
          writeEvent({ type: "meta", modelId });
        },
        onChunk: (text) => {
          writeEvent({ type: "chunk", text });
        },
      });
      writeEvent({
        type: "done",
        modelId: result.modelId,
        reply: result.reply,
      });
      res.end();
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }
      const clean = classifyServerGeminiError(
        err,
        "Gemini streaming request failed."
      );
      writeEvent({
        type: "error",
        error: clean.message,
        errorType: clean.errorType,
        statusCode: clean.statusCode,
      });
      res.end();
    }
  });

  router.get("/image/status", (_req, res) => {
    res.json(getServerImageStatus());
  });

  router.post("/image/test", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const result = await testServerImageAvailability(ctrl.signal);
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Image availability verification failed.");
    }
  });

  router.post("/image/test-paid", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const result = await runPaidServerImageTest(ctrl.signal);
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Paid image generation test failed.");
    }
  });

  router.post("/image/generate", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const body = (req.body || {}) as {
        prompt?: string;
        modelId?: string;
        quality?: "fast" | "balanced" | "high";
        attachments?: Array<{ mimeType?: string; base64Data?: string }>;
        mode?: "generate" | "edit" | "variation";
        aspectRatio?: string;
        previousInteractionId?: string;
        fallbackImage?: { mimeType?: string; base64Data?: string };
      };

      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      const attachments = Array.isArray(body.attachments)
        ? body.attachments
            .filter(
              (a) =>
                a &&
                typeof a.base64Data === "string" &&
                a.base64Data.length > 0
            )
            .map((a) => ({
              mimeType: a.mimeType || "image/png",
              base64Data: a.base64Data!,
            }))
        : [];

      if (!prompt && attachments.length === 0) {
        throw new ServerGeminiError(
          "An image prompt or reference image is required.",
          { errorType: "unsupported", statusCode: 400 }
        );
      }

      const aspectRatio: ImageAspectRatio =
        body.aspectRatio && VALID_ASPECT_RATIOS.has(body.aspectRatio)
          ? (body.aspectRatio as ImageAspectRatio)
          : "1:1";

      const result = await executeServerImageGeneration({
        prompt,
        attachments,
        mode: body.mode,
        aspectRatio,
        preferredModelId:
          typeof body.modelId === "string" ? body.modelId : undefined,
        quality:
          body.quality === "fast" ||
          body.quality === "balanced" ||
          body.quality === "high"
            ? body.quality
            : "balanced",
        previousInteractionId:
          typeof body.previousInteractionId === "string"
            ? body.previousInteractionId
            : undefined,
        fallbackImage:
          body.fallbackImage?.base64Data
            ? {
                mimeType: body.fallbackImage.mimeType || "image/png",
                base64Data: body.fallbackImage.base64Data,
              }
            : undefined,
        signal: ctrl.signal,
      });

      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Image generation failed.");
    }
  });

  router.post("/voice/test", async (_req, res) => {
    try {
      const result = await testServerGeminiVoice();
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Gemini voice verification failed.");
    }
  });

  router.post("/tts", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const body = (req.body || {}) as {
        text?: string;
        voiceOptionId?: string;
      };
      const result = await synthesizeServerGeminiTts({
        text: typeof body.text === "string" ? body.text : "",
        voiceOptionId:
          typeof body.voiceOptionId === "string" ? body.voiceOptionId : "Kore",
        signal: ctrl.signal,
      });
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Gemini TTS failed.");
    }
  });

  return router;
}
