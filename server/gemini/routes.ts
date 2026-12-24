import { Router, type Response } from "express";
import type { AuthenticatedRequest } from "../auth/firebaseAdminAuth";
import {
  isAdminFirebaseCaller,
  requireAuthorizedFirebaseUser,
} from "../auth/firebaseAdminAuth";
import type { ImageAspectRatio, RequestCapability } from "../../src/types/jarvis";
import type {
  ProviderChatMessage,
  ThinkingDepth,
} from "../../src/services/providers/types";
import { CentralConfigStore, sharedCentralConfigStore } from "../config/configStore";
import { ServerQuotaService, sharedQuotaService } from "../quota/quotaService";
import {
  resolveRequestId,
  type TracedRequest,
} from "../reliability/providerReliability";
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

export interface GeminiRouterOptions {
  configStore?: CentralConfigStore;
  quotaService?: ServerQuotaService;
  engines?: {
    generateChat?: typeof generateServerGeminiChat;
    generateChatStream?: typeof generateServerGeminiChatStream;
    executeImageGeneration?: typeof executeServerImageGeneration;
    runPaidImageTest?: typeof runPaidServerImageTest;
    synthesizeTts?: typeof synthesizeServerGeminiTts;
  };
}

interface ReservedGate {
  uid: string;
  tier: "user" | "admin";
  requestId: string;
  reservationId: string;
}

function createRequestAbortSignal(req: AuthenticatedRequest): AbortController {
  const controller = new AbortController();
  req.on("close", () => {
    if (!req.readableEnded && !req.complete) {
      controller.abort();
    }
  });
  return controller;
}

function sendRouteError(
  res: Response,
  err: unknown,
  fallback: string,
  requestId: string
): void {
  if (err instanceof DOMException && err.name === "AbortError") {
    if (!res.headersSent) {
      res.status(499).json({
        error: "Request cancelled.",
        errorType: "network",
        requestId,
      });
    }
    return;
  }
  const clean = classifyServerGeminiError(err, fallback);
  if (!res.headersSent) {
    res.status(clean.statusCode || 500).json({
      error: clean.message,
      errorType: clean.errorType,
      statusCode: clean.statusCode,
      requestId,
    });
  }
}

export function createGeminiRouter(options?: GeminiRouterOptions): Router {
  const configStore = options?.configStore || sharedCentralConfigStore;
  const quotaService = options?.quotaService || sharedQuotaService;
  const generateChatFn = options?.engines?.generateChat || generateServerGeminiChat;
  const generateChatStreamFn =
    options?.engines?.generateChatStream || generateServerGeminiChatStream;
  const executeImageFn =
    options?.engines?.executeImageGeneration || executeServerImageGeneration;
  const runPaidImageTestFn =
    options?.engines?.runPaidImageTest || runPaidServerImageTest;
  const synthesizeTtsFn = options?.engines?.synthesizeTts || synthesizeServerGeminiTts;

  const router = Router();
  router.use((req: TracedRequest, res, next) => {
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    req.requestId = requestId;
    res.setHeader("X-Request-Id", requestId);
    next();
  });
  router.use(requireAuthorizedFirebaseUser);

  const checkMaintenance = (
    req: AuthenticatedRequest & TracedRequest,
    res: Response
  ): boolean => {
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    const tier = isAdminFirebaseCaller(req.authUser) ? "admin" : "user";
    const maintenance = configStore.getConfig().maintenance;
    if (maintenance.enabled && tier !== "admin") {
      res.status(503).json({
        error: maintenance.message,
        errorType: "other",
        maintenance: true,
        requestId,
      });
      return false;
    }
    return true;
  };

  const enforceGenerationGate = async (
    req: AuthenticatedRequest & TracedRequest,
    res: Response,
    params: { modelId: string; providerId?: string }
  ): Promise<ReservedGate | null> => {
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    const uid = req.authUser?.uid || "";
    const tier: "user" | "admin" = isAdminFirebaseCaller(req.authUser) ? "admin" : "user";
    const providerId = params.providerId || "gemini";
    const modelId = (params.modelId || "default").trim().slice(0, 128) || "default";

    if (!checkMaintenance(req, res)) {
      return null;
    }

    if (modelId !== "default") {
      const availability = configStore.isModelAvailable(modelId, providerId, tier);
      if (!availability.allowed) {
        res.status(403).json({
          error: availability.reason || "Requested model is currently unavailable.",
          errorType: "model",
          replacementModelId: availability.replacementModelId,
          requestId,
        });
        return null;
      }
    }

    const reserve = await quotaService.reserveQuota({
      uid,
      tier,
      providerId,
      modelId,
      requestId,
    });
    if (!reserve.ok) {
      res.status(reserve.statusCode).json({
        ...reserve.payload,
        requestId,
      });
      return null;
    }

    return {
      uid,
      tier,
      requestId,
      reservationId: reserve.reservation.reservationId,
    };
  };

  router.get("/status", (_req, res) => {
    res.json({
      configured: isServerGeminiConfigured(),
      provider: "gemini",
      mode: "server_managed",
    });
  });

  router.get("/models", async (req: AuthenticatedRequest & TracedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    const forceRefresh = req.query.refresh === "1" || req.query.refresh === "true";
    try {
      const models = await discoverServerGeminiModels({
        forceRefresh,
        signal: ctrl.signal,
      });
      res.json({ models });
    } catch (err) {
      sendRouteError(res, err, "Failed to list Gemini models.", requestId);
    }
  });

  router.post("/test", async (req: AuthenticatedRequest & TracedRequest, res) => {
    if (!checkMaintenance(req, res)) return;
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    try {
      const result = await testServerGeminiConnection(ctrl.signal);
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Gemini connection test failed.", requestId);
    }
  });

  router.post("/chat", async (req: AuthenticatedRequest & TracedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    let gate: ReservedGate | null = null;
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
          requestId,
        });
        return;
      }

      const preferredModelId =
        typeof body.preferredModelId === "string"
          ? body.preferredModelId.trim()
          : undefined;
      gate = await enforceGenerationGate(req, res, {
        providerId: "gemini",
        modelId: preferredModelId || "default",
      });
      if (!gate) return;

      const inputChars = body.messages.reduce(
        (sum, m) => sum + (typeof m?.content === "string" ? m.content.length : 0),
        0
      );

      const result = await generateChatFn({
        messages: body.messages,
        systemInstruction:
          typeof body.systemInstruction === "string"
            ? body.systemInstruction
            : "You are JARVIS, a helpful AI assistant.",
        thinkingLevel: body.thinkingLevel,
        requiredCapability: body.requiredCapability,
        preferredModelId,
        signal: ctrl.signal,
      });

      await quotaService.commitQuota({
        uid: gate.uid,
        reservationId: gate.reservationId,
        inputChars,
        outputChars: typeof result.reply === "string" ? result.reply.length : 0,
      });
      gate = null;

      res.json(result);
    } catch (err) {
      if (gate) {
        await quotaService.releaseQuota({
          uid: gate.uid,
          reservationId: gate.reservationId,
          errorCode: err instanceof Error ? err.name : "gemini_chat_error",
        });
        gate = null;
      }
      sendRouteError(res, err, "Gemini chat generation failed.", requestId);
    }
  });

  router.post("/chat/stream", async (req: AuthenticatedRequest & TracedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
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
        requestId,
      });
      return;
    }

    const preferredModelId =
      typeof body.preferredModelId === "string"
        ? body.preferredModelId.trim()
        : undefined;
    // Reserve quota and verify maintenance/model BEFORE committing SSE headers.
    let gate = await enforceGenerationGate(req, res, {
      providerId: "gemini",
      modelId: preferredModelId || "default",
    });
    if (!gate) return;

    const inputChars = body.messages.reduce(
      (sum, m) => sum + (typeof m?.content === "string" ? m.content.length : 0),
      0
    );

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
      const result = await generateChatStreamFn({
        messages: body.messages,
        systemInstruction:
          typeof body.systemInstruction === "string"
            ? body.systemInstruction
            : "You are JARVIS, a helpful AI assistant.",
        thinkingLevel: body.thinkingLevel,
        requiredCapability: body.requiredCapability,
        preferredModelId,
        signal: ctrl.signal,
        onMeta: (modelId) => {
          writeEvent({ type: "meta", modelId, requestId });
        },
        onChunk: (text) => {
          writeEvent({ type: "chunk", text });
        },
      });

      const outputChars = typeof result.reply === "string" ? result.reply.length : 0;
      if (gate) {
        if (outputChars > 0) {
          await quotaService.commitQuota({
            uid: gate.uid,
            reservationId: gate.reservationId,
            inputChars,
            outputChars,
          });
        } else {
          await quotaService.releaseQuota({
            uid: gate.uid,
            reservationId: gate.reservationId,
            errorCode: "empty_stream",
          });
        }
        gate = null;
      }

      writeEvent({
        type: "done",
        modelId: result.modelId,
        reply: result.reply,
        requestId,
      });
      res.end();
    } catch (err) {
      if (gate) {
        await quotaService.releaseQuota({
          uid: gate.uid,
          reservationId: gate.reservationId,
          errorCode:
            err instanceof DOMException && err.name === "AbortError"
              ? "client_aborted"
              : err instanceof Error
                ? err.name
                : "gemini_stream_error",
        });
        gate = null;
      }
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
        requestId,
      });
      res.end();
    }
  });

  router.get("/image/status", (_req, res) => {
    res.json(getServerImageStatus());
  });

  router.post("/image/test", async (req: AuthenticatedRequest & TracedRequest, res) => {
    if (!checkMaintenance(req, res)) return;
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    try {
      const result = await testServerImageAvailability(ctrl.signal);
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Image availability verification failed.", requestId);
    }
  });

  router.post("/image/test-paid", async (req: AuthenticatedRequest & TracedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    let gate: ReservedGate | null = null;
    try {
      gate = await enforceGenerationGate(req, res, {
        providerId: "gemini",
        modelId: "image-test-paid",
      });
      if (!gate) return;

      const result = await runPaidImageTestFn(ctrl.signal);
      await quotaService.commitQuota({
        uid: gate.uid,
        reservationId: gate.reservationId,
      });
      gate = null;
      res.json(result);
    } catch (err) {
      if (gate) {
        await quotaService.releaseQuota({
          uid: gate.uid,
          reservationId: gate.reservationId,
          errorCode: err instanceof Error ? err.name : "gemini_image_test_error",
        });
        gate = null;
      }
      sendRouteError(res, err, "Paid image generation test failed.", requestId);
    }
  });

  router.post("/image/generate", async (req: AuthenticatedRequest & TracedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    let gate: ReservedGate | null = null;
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

      const preferredModelId =
        typeof body.modelId === "string" ? body.modelId.trim() : undefined;
      gate = await enforceGenerationGate(req, res, {
        providerId: "gemini",
        modelId: preferredModelId || "default",
      });
      if (!gate) return;

      const aspectRatio: ImageAspectRatio =
        body.aspectRatio && VALID_ASPECT_RATIOS.has(body.aspectRatio)
          ? (body.aspectRatio as ImageAspectRatio)
          : "1:1";

      const result = await executeImageFn({
        prompt,
        attachments,
        mode: body.mode,
        aspectRatio,
        preferredModelId,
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

      await quotaService.commitQuota({
        uid: gate.uid,
        reservationId: gate.reservationId,
        inputChars: prompt.length,
      });
      gate = null;

      res.json(result);
    } catch (err) {
      if (gate) {
        await quotaService.releaseQuota({
          uid: gate.uid,
          reservationId: gate.reservationId,
          errorCode: err instanceof Error ? err.name : "gemini_image_error",
        });
        gate = null;
      }
      sendRouteError(res, err, "Image generation failed.", requestId);
    }
  });

  router.post("/voice/test", async (req: AuthenticatedRequest & TracedRequest, res) => {
    if (!checkMaintenance(req, res)) return;
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    try {
      const result = await testServerGeminiVoice();
      res.json(result);
    } catch (err) {
      sendRouteError(res, err, "Gemini voice verification failed.", requestId);
    }
  });

  router.post("/tts", async (req: AuthenticatedRequest & TracedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    let gate: ReservedGate | null = null;
    try {
      const body = (req.body || {}) as {
        text?: string;
        voiceOptionId?: string;
      };
      const text = typeof body.text === "string" ? body.text : "";
      gate = await enforceGenerationGate(req, res, {
        providerId: "gemini",
        modelId: "gemini-tts",
      });
      if (!gate) return;

      const result = await synthesizeTtsFn({
        text,
        voiceOptionId:
          typeof body.voiceOptionId === "string" ? body.voiceOptionId : "Kore",
        signal: ctrl.signal,
      });

      await quotaService.commitQuota({
        uid: gate.uid,
        reservationId: gate.reservationId,
        inputChars: text.length,
      });
      gate = null;

      res.json(result);
    } catch (err) {
      if (gate) {
        await quotaService.releaseQuota({
          uid: gate.uid,
          reservationId: gate.reservationId,
          errorCode: err instanceof Error ? err.name : "gemini_tts_error",
        });
        gate = null;
      }
      sendRouteError(res, err, "Gemini TTS failed.", requestId);
    }
  });

  return router;
}
