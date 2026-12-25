import "dotenv/config";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import { createCentralConfigRouter } from "./server/config/routes";
import { createQuotaRouter } from "./server/quota/routes";
import { createRewardedAdsRouter } from "./server/ads/routes";
import { createUploadsRouter } from "./server/uploads/routes";
import { createNotificationsRouter } from "./server/notifications/routes";
import { initializePlatformServices } from "./server/storage/bootstrap";
import {
  normalizeApiError,
  requestTracingMiddleware,
  resolveRequestId,
  type TracedRequest,
} from "./server/reliability/providerReliability";
import { createGeminiRouter } from "./server/gemini/routes";
import { createImageRouter } from "./server/image/routes";
import { createUniversalProviderRouter } from "./server/providers/universalProxy";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function sanitizeServerLogText(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-or-v1-[0-9A-Za-z\-_]{12,}|sk-or-[0-9A-Za-z\-_]{12,}|sk-ant-[0-9A-Za-z\-_]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|hf_[0-9A-Za-z]{12,}|cf_[0-9A-Za-z\-_]{12,})\b/g,
      "[REDACTED_KEY]"
    )
    .slice(0, 240);
}

function buildAllowedOrigins(): Set<string> {
  const origins = new Set<string>([
    "https://localhost",
    "http://localhost",
    "https://localhost:3000",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "capacitor://localhost",
  ]);
  const appUrl = (process.env.APP_URL || "").trim();
  if (appUrl && appUrl !== "MY_APP_URL") {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }
  const extra = (process.env.ALLOWED_CORS_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const item of extra) {
    try {
      origins.add(new URL(item).origin);
    } catch {
      // ignore malformed origin
    }
  }
  return origins;
}

const ALLOWED_CORS_ORIGINS = buildAllowedOrigins();

function isOriginAllowed(origin: string, req: Request): boolean {
  if (ALLOWED_CORS_ORIGINS.has(origin)) {
    return true;
  }
  const forwardedHost = req.get("x-forwarded-host") || req.get("host");
  if (forwardedHost) {
    const proto = (req.get("x-forwarded-proto") || req.protocol || "https")
      .split(",")[0]
      .trim();
    if (origin === `${proto}://${forwardedHost}`) {
      return true;
    }
  }
  return false;
}

async function startServer() {
  const platformServices = await initializePlatformServices();
  const app = express();
  app.set("trust proxy", 1);

  app.use("/api", requestTracingMiddleware);

  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      if (isOriginAllowed(origin, req)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization, X-Request-Id"
        );
        res.setHeader("Access-Control-Expose-Headers", "X-Request-Id, Retry-After");
        res.setHeader("Access-Control-Max-Age", "86400");
      } else {
        console.warn(
          `[API CORS] Blocked origin="${sanitizeServerLogText(origin)}" method=${req.method} path=${req.path}`
        );
      }
    }

    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }

    next();
  });

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      appName: "JARVIS",
      subtitle: "Your Personal AI Assistant",
      company: "Ayan Itqan Tech",
      product: "JARVIS AI",
      project: "JARVIS Mobile",
    });
  });

  app.get("/api/config", (_req: Request, res: Response) => {
    const current = platformServices.configStore.getPublicPayload({ isAdmin: false });
    res.setHeader("Cache-Control", "no-store");
    res.json({
      schemaVersion: 1,
      configVersion: current.configVersion,
      identity: current.identity,
      models: {
        defaultModel: (process.env.DEFAULT_MODEL || current.models.defaultModel || "").trim(),
        fallbackModel: (process.env.FALLBACK_MODEL || current.models.fallbackModel || "").trim(),
      },
      maintenance: current.maintenance,
      appUpdate: current.appUpdate,
      featureFlags: current.featureFlags,
      upstreamNotice: current.upstreamNotice,
    });
  });

  app.use(express.json({ limit: "25mb" }));

  app.use("/api/platform/config", createCentralConfigRouter(platformServices.configStore));
  app.use("/api/quota", createQuotaRouter(platformServices.quotaService));
  app.use("/api/ads", createRewardedAdsRouter(platformServices.rewardService));
  app.use("/api/uploads", createUploadsRouter(platformServices.uploadService));
  app.use("/api/notifications", createNotificationsRouter(platformServices.notificationService));
  app.use(
    "/api/gemini",
    createGeminiRouter({
      configStore: platformServices.configStore,
      quotaService: platformServices.quotaService,
    })
  );
  app.use(
    "/api/image",
    createImageRouter({
      configStore: platformServices.configStore,
      quotaService: platformServices.quotaService,
    })
  );
  app.use(
    "/api/providers",
    createUniversalProviderRouter({
      configStore: platformServices.configStore,
      quotaService: platformServices.quotaService,
    })
  );

  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({
      error: "Not found",
    });
  });

  app.use(
    "/api",
    (
      err: { type?: string; status?: number; statusCode?: number; message?: string },
      req: TracedRequest,
      res: Response,
      next: NextFunction
    ) => {
      if (res.headersSent) {
        next(err);
        return;
      }
      const requestId = req.requestId || resolveRequestId(req.headers["x-request-id"]);
      res.setHeader("X-Request-Id", requestId);
      if (err?.type === "entity.too.large" || err?.status === 413 || err?.statusCode === 413) {
        res.status(413).json(
          normalizeApiError({
            message: "Request payload exceeds the maximum allowed size.",
            code: "payload_too_large",
            statusCode: 413,
            requestId,
            errorType: "unsupported",
            retryable: false,
          })
        );
        return;
      }
      if (
        err?.type === "entity.parse.failed" ||
        (err instanceof SyntaxError && (err as { status?: number }).status === 400)
      ) {
        res.status(400).json(
          normalizeApiError({
            message: "Malformed JSON request payload.",
            code: "invalid_json",
            statusCode: 400,
            requestId,
            errorType: "unsupported",
            retryable: false,
          })
        );
        return;
      }
      res.status(500).json(
        normalizeApiError({
          message: "Internal server error.",
          code: "internal_error",
          statusCode: 500,
          requestId,
          errorType: "other",
          retryable: false,
        })
      );
    }
  );

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req: Request, res: Response) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  const port = Number(process.env.PORT) || 3000;
  // Default to loopback in development; opt into LAN exposure via HOST.
  const host =
    process.env.HOST?.trim() ||
    (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
  app.listen(port, host, () => {
    console.log(`JARVIS web host listening on http://${host}:${port}`);
  });
}

startServer().catch((err) => {
  console.error(
    "[startup] Fatal server startup error:",
    sanitizeServerLogText(err instanceof Error ? err.message : String(err))
  );
  process.exit(1);
});
