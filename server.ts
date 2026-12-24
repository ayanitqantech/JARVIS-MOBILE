import "dotenv/config";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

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
  const app = express();
  app.set("trust proxy", 1);

  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      if (isOriginAllowed(origin, req)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization"
        );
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
    res.setHeader("Cache-Control", "no-store");
    res.json({
      schemaVersion: 1,
      identity: {
        creator: "Ajmain Adil",
        founderAndCeo: "Ajmain Adil",
        company: "Ayan Itqan Tech",
        product: "JARVIS AI",
        project: "JARVIS Mobile",
        attribution: "Developed by Ayan Itqan Tech",
      },
      models: {
        defaultModel: (process.env.DEFAULT_MODEL || "").trim(),
        fallbackModel: (process.env.FALLBACK_MODEL || "").trim(),
      },
      maintenance: {
        enabled: (process.env.MAINTENANCE_MODE || "").trim().toLowerCase() === "true",
        message:
          (process.env.MAINTENANCE_MESSAGE || "").trim() ||
          "JARVIS AI is currently undergoing scheduled maintenance. Please try again shortly.",
      },
      appUpdate: {
        latestVersion: "",
        minSupportedVersion: "",
        releaseNotes: "",
        downloadUrl: "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/latest",
      },
      upstreamNotice:
        "Usage quotas are configurable early-launch allowances. Actual throughput remains subject to upstream AI provider rate limits and free-tier restrictions.",
    });
  });

  app.use(express.json({ limit: "25mb" }));

  app.use("/api/gemini", createGeminiRouter());
  app.use("/api/image", createImageRouter());
  app.use("/api/providers", createUniversalProviderRouter());

  app.use("/api", (_req: Request, res: Response) => {
    res.status(404).json({
      error: "Not found",
    });
  });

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
  app.listen(port, "0.0.0.0", () => {
    console.log(`JARVIS web host listening on http://0.0.0.0:${port}`);
  });
}

startServer();
