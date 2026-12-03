import { Router, type Response } from "express";
import type {
  CloudflareAuthMode,
  ImageAspectRatio,
  ImageProviderId,
  ImageQualityTier,
} from "../../src/types/jarvis";
import {
  ALL_CURATED_IMAGE_MODELS,
  CLOUDFLARE_IMAGE_MODELS,
  GEMINI_IMAGE_MODELS,
} from "../../src/services/image/imageModelRegistry";
import {
  requireAuthorizedFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import { classifyServerGeminiError, ServerGeminiError } from "../gemini/geminiClient";
import {
  executeServerImageGeneration,
  getServerImageStatus,
  testServerImageAvailability,
} from "../gemini/imageEngine";
import {
  executeCloudflareImageGeneration,
  getCloudflareImageServerStatus,
  testCloudflareImageConnection,
} from "./cloudflareImageEngine";

const VALID_ASPECT_RATIOS: ReadonlySet<string> = new Set([
  "1:1",
  "3:4",
  "4:3",
  "9:16",
  "16:9",
]);

const VALID_QUALITIES: ReadonlySet<string> = new Set([
  "fast",
  "balanced",
  "high",
]);

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 20;
const uidRequestTimestamps = new Map<string, number[]>();

function checkAndRecordRateLimit(uid: string): boolean {
  const now = Date.now();
  const prev = (uidRequestTimestamps.get(uid) || []).filter(
    (ts) => now - ts < RATE_WINDOW_MS
  );
  if (prev.length >= RATE_MAX_REQUESTS) {
    uidRequestTimestamps.set(uid, prev);
    return false;
  }
  prev.push(now);
  uidRequestTimestamps.set(uid, prev);
  return true;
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

function sendImageRouteError(
  res: Response,
  err: unknown,
  fallback: string
): void {
  if (err instanceof DOMException && err.name === "AbortError") {
    if (!res.headersSent) {
      res.status(499).json({ error: "Request cancelled.", errorType: "network" });
    }
    return;
  }
  const clean = classifyServerGeminiError(err, fallback, "AI Image Generator");
  if (!res.headersSent) {
    res.status(clean.statusCode || 500).json({
      error: clean.message,
      errorType: clean.errorType,
      statusCode: clean.statusCode,
    });
  }
}

export function createImageRouter(): Router {
  const router = Router();
  router.use(requireAuthorizedFirebaseUser);

  router.get("/status", (_req, res) => {
    const gemini = getServerImageStatus();
    const cloudflare = getCloudflareImageServerStatus();
    res.json({
      providers: {
        google_gemini: {
          configured: gemini.configured,
          discoveredImageModels: gemini.discoveredImageModels,
          generationTestedAtMs: gemini.generationTestedAtMs,
        },
        cloudflare,
      },
    });
  });

  router.get("/models", (_req, res) => {
    const gemini = getServerImageStatus();
    res.json({
      models: ALL_CURATED_IMAGE_MODELS,
      byProvider: {
        google_gemini: GEMINI_IMAGE_MODELS,
        cloudflare: CLOUDFLARE_IMAGE_MODELS,
      },
      discoveredGeminiModels: gemini.discoveredImageModels,
    });
  });

  router.post("/test", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const body = (req.body || {}) as {
        providerId?: ImageProviderId;
        authMode?: CloudflareAuthMode;
        accountId?: string;
        apiToken?: string;
        workerUrl?: string;
      };
      if (body.providerId === "cloudflare") {
        const result = await testCloudflareImageConnection({
          authMode: body.authMode,
          byokAccountId: body.accountId,
          byokApiToken: body.apiToken,
          customWorkerUrl: body.workerUrl,
          signal: ctrl.signal,
        });
        res.json(result);
        return;
      }
      const result = await testServerImageAvailability(ctrl.signal);
      res.json(result);
    } catch (err) {
      sendImageRouteError(res, err, "Image provider connection test failed.");
    }
  });

  router.post("/generate", async (req: AuthenticatedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    try {
      const uid = req.authUser?.uid || "anonymous";
      if (!checkAndRecordRateLimit(uid)) {
        res.status(429).json({
          error:
            "Too many image generation requests in the last minute. Please wait a moment.",
          errorType: "quota",
          statusCode: 429,
        });
        return;
      }

      const body = (req.body || {}) as {
        providerId?: ImageProviderId;
        modelId?: string;
        quality?: string;
        aspectRatio?: string;
        mode?: "generate" | "edit" | "variation";
        prompt?: string;
        attachments?: Array<{ mimeType?: string; base64Data?: string }>;
        previousInteractionId?: string;
        fallbackImage?: { mimeType?: string; base64Data?: string };
        cloudflareAuthMode?: CloudflareAuthMode;
        cloudflareAccountId?: string;
        cloudflareApiToken?: string;
        cloudflareWorkerUrl?: string;
      };

      const providerId: ImageProviderId =
        body.providerId === "cloudflare" ? "cloudflare" : "google_gemini";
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
      const quality: ImageQualityTier =
        body.quality && VALID_QUALITIES.has(body.quality)
          ? (body.quality as ImageQualityTier)
          : "balanced";

      if (providerId === "cloudflare") {
        const referenceImage =
          attachments[0] ||
          (body.fallbackImage?.base64Data
            ? {
                mimeType: body.fallbackImage.mimeType || "image/png",
                base64Data: body.fallbackImage.base64Data,
              }
            : undefined);

        const result = await executeCloudflareImageGeneration({
          prompt,
          modelId: typeof body.modelId === "string" ? body.modelId : undefined,
          quality,
          aspectRatio,
          mode: body.mode,
          referenceImage,
          authMode: body.cloudflareAuthMode,
          byokAccountId: body.cloudflareAccountId,
          byokApiToken: body.cloudflareApiToken,
          customWorkerUrl: body.cloudflareWorkerUrl,
          signal: ctrl.signal,
        });
        res.json(result);
        return;
      }

      const result = await executeServerImageGeneration({
        prompt,
        attachments,
        mode: body.mode,
        aspectRatio,
        preferredModelId:
          typeof body.modelId === "string" ? body.modelId : undefined,
        quality,
        previousInteractionId:
          typeof body.previousInteractionId === "string"
            ? body.previousInteractionId
            : undefined,
        fallbackImage: body.fallbackImage?.base64Data
          ? {
              mimeType: body.fallbackImage.mimeType || "image/png",
              base64Data: body.fallbackImage.base64Data,
            }
          : undefined,
        signal: ctrl.signal,
      });

      res.json({
        ...result,
        providerId: "google_gemini",
      });
    } catch (err) {
      sendImageRouteError(res, err, "Image generation failed.");
    }
  });

  return router;
}
