import "dotenv/config";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  AuthVerificationError,
  verifyBearerIdToken,
} from "./server/auth/verifyFirebaseToken.ts";
import {
  getActiveProviderIdForUser,
  getProviderConfigurationForUser,
  getProviderImplementation,
  listPublicProvidersForUser,
  removeProviderKeyForUser,
  setActiveProviderIdForUser,
  testProviderConnectionForUser,
  updateProviderConfigurationForUser,
} from "./server/providers/providerStore.ts";
import {
  buildJarvisSystemInstruction,
  extractCleanErrorMessage,
} from "./server/providers/systemPromptBuilder.ts";
import type { ProviderId } from "./server/providers/types.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_PROVIDERS = new Set<ProviderId>(["groq", "openai", "gemini"]);

function parseProviderId(raw: unknown): ProviderId | null {
  if (typeof raw !== "string") return null;
  return VALID_PROVIDERS.has(raw as ProviderId) ? (raw as ProviderId) : null;
}

interface AuthenticatedRequest extends Request {
  authUid?: string;
}

function sanitizeServerLogText(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-[0-9A-Za-z\-_]{12,})\b/g, "[REDACTED_KEY]")
    .slice(0, 240);
}

async function requireVerifiedUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const decoded = await verifyBearerIdToken(req.headers.authorization);
    req.authUid = decoded.uid;
    next();
  } catch (err) {
    const code =
      err instanceof AuthVerificationError ? err.code : "UNAUTHORIZED";
    const message =
      err instanceof Error
        ? err.message
        : "Authentication required to access JARVIS.";
    console.warn(
      `[API Auth] 401 ${req.method} ${req.path} code=${code} reason="${sanitizeServerLogText(message)}"`
    );
    res.status(401).json({
      error: message,
      code,
    });
  }
}

interface IncomingMessage {
  role: "user" | "assistant";
  content: string;
}

interface ChatRequestBody {
  messages?: IncomingMessage[];
  providerId?: ProviderId;
  systemInstruction?: string;
  userName?: string;
  language?: "en" | "bn" | "bilingual";
  maxMemoryFragments?: number;
  voiceMode?: boolean;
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
  app.use(express.json({ limit: "1mb" }));

  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin) {
      if (isOriginAllowed(origin, req)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader(
          "Access-Control-Allow-Methods",
          "GET, POST, DELETE, OPTIONS"
        );
        res.setHeader(
          "Access-Control-Allow-Headers",
          "Authorization, Content-Type"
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
      company: "AYANITQAN TECH",
    });
  });

  app.get(
    "/api/providers",
    requireVerifiedUser,
    (req: AuthenticatedRequest, res: Response) => {
      try {
        res.json(listPublicProvidersForUser(req.authUid!));
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : "Failed to load provider state.";
        console.error(
          `[API Providers] 500 GET /api/providers reason="${sanitizeServerLogText(message)}"`
        );
        res.status(500).json({ error: "Failed to load AI providers." });
      }
    }
  );

  app.post(
    "/api/providers/select",
    requireVerifiedUser,
    (req: AuthenticatedRequest, res: Response) => {
      const providerId = parseProviderId(req.body?.providerId);
      if (!providerId) {
        res.status(400).json({ error: "Invalid provider ID." });
        return;
      }

      setActiveProviderIdForUser(req.authUid!, providerId);
      res.json({
        ok: true,
        ...listPublicProvidersForUser(req.authUid!),
      });
    }
  );

  app.post(
    "/api/providers/configure",
    requireVerifiedUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const providerId = parseProviderId(req.body?.providerId);
      if (!providerId) {
        res.status(400).json({ error: "Invalid provider ID." });
        return;
      }

      try {
        const result = await updateProviderConfigurationForUser({
          uid: req.authUid!,
          providerId,
          apiKey:
            typeof req.body?.apiKey === "string" ? req.body.apiKey : undefined,
          customEndpoint:
            typeof req.body?.customEndpoint === "string"
              ? req.body.customEndpoint
              : undefined,
          setActive: Boolean(req.body?.setActive),
        });

        if (!result.ok) {
          res.status(400).json({
            error: result.message,
            testResult: result.testResult,
            ...listPublicProvidersForUser(req.authUid!),
          });
          return;
        }

        res.json({
          ok: true,
          message: result.message,
          testResult: result.testResult,
          ...listPublicProvidersForUser(req.authUid!),
        });
      } catch (err) {
        res.status(400).json({
          error:
            err instanceof Error
              ? err.message
              : "Failed to update provider configuration.",
          ...listPublicProvidersForUser(req.authUid!),
        });
      }
    }
  );

  app.post(
    "/api/providers/test",
    requireVerifiedUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const providerId = parseProviderId(req.body?.providerId);
      if (!providerId) {
        res.status(400).json({ error: "Invalid provider ID." });
        return;
      }

      const result = await testProviderConnectionForUser(
        req.authUid!,
        providerId
      );
      res.status(result.ok ? 200 : 400).json({
        ...result,
        ...listPublicProvidersForUser(req.authUid!),
      });
    }
  );

  app.delete(
    "/api/providers/:providerId/key",
    requireVerifiedUser,
    (req: AuthenticatedRequest, res: Response) => {
      const providerId = parseProviderId(req.params.providerId);
      if (!providerId) {
        res.status(400).json({ error: "Invalid provider ID." });
        return;
      }

      removeProviderKeyForUser(req.authUid!, providerId);
      res.json({
        ok: true,
        ...listPublicProvidersForUser(req.authUid!),
      });
    }
  );

  app.post(
    "/api/chat",
    requireVerifiedUser,
    async (req: AuthenticatedRequest, res: Response) => {
      const uid = req.authUid!;
      const body = (req.body || {}) as ChatRequestBody;
      const rawMessages = Array.isArray(body.messages) ? body.messages : [];
      if (rawMessages.length === 0) {
        res.status(400).json({ error: "At least one message is required." });
        return;
      }

      const providerId =
        parseProviderId(body.providerId) || getActiveProviderIdForUser(uid);
      const provider = getProviderImplementation(providerId);
      const configuration = getProviderConfigurationForUser(uid, providerId);

      if (!configuration.apiKey.trim()) {
        res.status(401).json({
          error: `${provider.name} API key is missing. Configure it in Settings > AI Provider.`,
          code: "MISSING_API_KEY",
          providerId,
        });
        return;
      }

      const maxFragments = Math.min(
        Math.max(Number(body.maxMemoryFragments) || 12, 2),
        24
      );

      const sanitizedMessages = rawMessages
        .slice(-maxFragments)
        .filter(
          (m) => typeof m?.content === "string" && m.content.trim().length > 0
        )
        .map((m) => ({
          role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
          content: m.content.slice(0, 8000),
        }));

      if (sanitizedMessages.length === 0) {
        res.status(400).json({ error: "Message content cannot be empty." });
        return;
      }

      const systemInstruction = buildJarvisSystemInstruction({
        userName: typeof body.userName === "string" ? body.userName : "User",
        language:
          body.language === "bn" || body.language === "en"
            ? body.language
            : "bilingual",
        customInstructions:
          typeof body.systemInstruction === "string"
            ? body.systemInstruction
            : "",
        voiceMode: Boolean(body.voiceMode),
      });

      const controller = new AbortController();
      req.on("close", () => {
        if (!res.writableEnded) {
          controller.abort();
        }
      });

      try {
        const result = await provider.generateResponse(
          sanitizedMessages,
          systemInstruction,
          configuration,
          controller.signal
        );

        // Do not expose model names/IDs to chat UI
        res.json({
          reply: result.reply,
          providerId: result.providerId,
        });
      } catch (err) {
        const { message, statusCode } = extractCleanErrorMessage(
          err,
          `${provider.name} request failed.`
        );
        const httpStatus =
          statusCode && statusCode >= 400 && statusCode <= 599
            ? statusCode
            : 502;
        res.status(httpStatus).json({
          error: message,
          providerId,
        });
      }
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
  app.listen(port, "0.0.0.0", () => {
    console.log(`JARVIS server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
