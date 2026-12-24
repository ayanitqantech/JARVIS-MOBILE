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
  isAdminFirebaseCaller,
  requireAuthorizedFirebaseUser,
  type AuthenticatedRequest,
} from "../auth/firebaseAdminAuth";
import { CentralConfigStore, sharedCentralConfigStore } from "../config/configStore";
import { classifyServerGeminiError, ServerGeminiError } from "../gemini/geminiClient";
import {
  executeServerImageGeneration,
  getServerImageStatus,
  testServerImageAvailability,
} from "../gemini/imageEngine";
import { ServerQuotaService, sharedQuotaService } from "../quota/quotaService";
import {
  resolveRequestId,
  type TracedRequest,
} from "../reliability/providerReliability";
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
const MAX_TRACKED_UIDS = 500;
const uidRequestTimestamps = new Map<string, number[]>();

function pruneStaleRateLimitEntries(now: number): void {
  if (uidRequestTimestamps.size <= MAX_TRACKED_UIDS) return;
  for (const [key, list] of uidRequestTimestamps.entries()) {
    const active = list.filter((ts) => now - ts < RATE_WINDOW_MS);
    if (active.length === 0) {
      uidRequestTimestamps.delete(key);
    } else {
      uidRequestTimestamps.set(key, active);
    }
  }
}

function checkAndRecordRateLimit(uid: string): boolean {
  const now = Date.now();
  pruneStaleRateLimitEntries(now);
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

export interface ImageRouterOptions {
  configStore?: CentralConfigStore;
  quotaService?: ServerQuotaService;
  engines?: {
    executeGeminiImage?: typeof executeServerImageGeneration;
    executeCloudflareImage?: typeof executeCloudflareImageGeneration;
  };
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
  const clean = classifyServerGeminiError(err, fallback, "AI Image Generator");
  if (!res.headersSent) {
    res.status(clean.statusCode || 500).json({
      error: clean.message,
      errorType: clean.errorType,
      statusCode: clean.statusCode,
      requestId,
    });
  }
}

export function createImageRouter(options?: ImageRouterOptions): Router {
  const configStore = options?.configStore || sharedCentralConfigStore;
  const quotaService = options?.quotaService || sharedQuotaService;
  const executeGeminiImageFn =
    options?.engines?.executeGeminiImage || executeServerImageGeneration;
  const executeCloudflareImageFn =
    options?.engines?.executeCloudflareImage || executeCloudflareImageGeneration;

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

  router.post("/test", async (req: AuthenticatedRequest & TracedRequest, res) => {
    if (!checkMaintenance(req, res)) return;
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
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
      sendImageRouteError(
        res,
        err,
        "Image provider connection test failed.",
        requestId
      );
    }
  });

  router.post("/generate", async (req: AuthenticatedRequest & TracedRequest, res) => {
    const ctrl = createRequestAbortSignal(req);
    const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
    let reservationId: string | null = null;
    const uid = req.authUser?.uid || "";
    const tier: "user" | "admin" = isAdminFirebaseCaller(req.authUser) ? "admin" : "user";

    try {
      if (!checkMaintenance(req, res)) return;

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
      const canonicalProviderKey = providerId === "cloudflare" ? "cloudflare" : "gemini";
      const requestedModelId =
        typeof body.modelId === "string" ? body.modelId.trim().slice(0, 128) : "";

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

      if (requestedModelId) {
        const availability = configStore.isModelAvailable(
          requestedModelId,
          canonicalProviderKey,
          tier
        );
        if (!availability.allowed) {
          res.status(403).json({
            error: availability.reason || "Requested model is currently unavailable.",
            errorType: "model",
            replacementModelId: availability.replacementModelId,
            requestId,
          });
          return;
        }
      }

      if (!checkAndRecordRateLimit(uid || "anonymous")) {
        res.status(429).json({
          error:
            "Too many image generation requests in the last minute. Please wait a moment.",
          errorType: "quota",
          statusCode: 429,
          requestId,
        });
        return;
      }

      const reserve = await quotaService.reserveQuota({
        uid,
        tier,
        providerId: canonicalProviderKey,
        modelId: requestedModelId || "default",
        requestId,
      });
      if (!reserve.ok) {
        res.status(reserve.statusCode).json({
          ...reserve.payload,
          requestId,
        });
        return;
      }
      reservationId = reserve.reservation.reservationId;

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

        const result = await executeCloudflareImageFn({
          prompt,
          modelId: requestedModelId || undefined,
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
        await quotaService.commitQuota({
          uid,
          reservationId,
          inputChars: prompt.length,
        });
        reservationId = null;
        res.json(result);
        return;
      }

      const result = await executeGeminiImageFn({
        prompt,
        attachments,
        mode: body.mode,
        aspectRatio,
        preferredModelId: requestedModelId || undefined,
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

      await quotaService.commitQuota({
        uid,
        reservationId,
        inputChars: prompt.length,
      });
      reservationId = null;

      res.json({
        ...result,
        providerId: "google_gemini",
      });
    } catch (err) {
      if (reservationId && uid) {
        await quotaService.releaseQuota({
          uid,
          reservationId,
          errorCode: err instanceof Error ? err.name : "image_generation_error",
        });
        reservationId = null;
      }
      sendImageRouteError(res, err, "Image generation failed.", requestId);
    }
  });

  return router;
}
