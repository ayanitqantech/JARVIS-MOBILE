import { GoogleGenAI } from "@google/genai";

let cachedDefaultClientKey = "";
let cachedDefaultClient: GoogleGenAI | null = null;

let cachedTtsClientKey = "";
let cachedTtsClient: GoogleGenAI | null = null;

export function getServerGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || "").trim();
}

export function isServerGeminiConfigured(): boolean {
  return Boolean(getServerGeminiApiKey());
}

export function getServerGeminiClient(): GoogleGenAI {
  const apiKey = getServerGeminiApiKey();
  if (!apiKey) {
    throw new ServerGeminiError(
      "Google Gemini API key is not configured on the server yet. Add GEMINI_API_KEY in Settings > Secrets.",
      { errorType: "auth", statusCode: 503 }
    );
  }
  if (!cachedDefaultClient || cachedDefaultClientKey !== apiKey) {
    cachedDefaultClientKey = apiKey;
    cachedDefaultClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedDefaultClient;
}

export function getServerGeminiTtsClient(): GoogleGenAI {
  const apiKey = getServerGeminiApiKey();
  if (!apiKey) {
    throw new ServerGeminiError(
      "Google Gemini API key is not configured on the server yet. Add GEMINI_API_KEY in Settings > Secrets.",
      { errorType: "auth", statusCode: 503 }
    );
  }
  if (!cachedTtsClient || cachedTtsClientKey !== apiKey) {
    cachedTtsClientKey = apiKey;
    cachedTtsClient = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedTtsClient;
}

export function sanitizeServerMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(
      /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|xi-[0-9A-Za-z\-_]{12,})\b/g,
      "[REDACTED_KEY]"
    )
    .trim()
    .slice(0, 300);
}

export class ServerGeminiError extends Error {
  readonly errorType:
    | "auth"
    | "quota"
    | "model"
    | "network"
    | "unsupported"
    | "other";
  readonly statusCode: number;

  constructor(
    message: string,
    meta?: {
      errorType?:
        | "auth"
        | "quota"
        | "model"
        | "network"
        | "unsupported"
        | "other";
      statusCode?: number;
    }
  ) {
    super(sanitizeServerMessage(message));
    this.name = "ServerGeminiError";
    this.errorType = meta?.errorType || "other";
    this.statusCode = meta?.statusCode || 500;
  }
}

export interface CleanServerError {
  message: string;
  statusCode: number;
  errorType: "auth" | "quota" | "model" | "network" | "unsupported" | "other";
  isModelUnavailable: boolean;
  isAuthError: boolean;
  isPermissionError: boolean;
  isRateLimitError: boolean;
  isNetworkError: boolean;
}

export function classifyServerGeminiError(
  rawError: unknown,
  fallbackText: string,
  providerLabel = "Google Gemini"
): CleanServerError {
  if (rawError instanceof ServerGeminiError) {
    return {
      message: rawError.message,
      statusCode: rawError.statusCode,
      errorType: rawError.errorType,
      isModelUnavailable: rawError.errorType === "model",
      isAuthError: rawError.errorType === "auth" && rawError.statusCode === 401,
      isPermissionError:
        rawError.errorType === "auth" && rawError.statusCode === 403,
      isRateLimitError: rawError.errorType === "quota",
      isNetworkError: rawError.errorType === "network",
    };
  }

  const rawString =
    rawError instanceof Error ? rawError.message : String(rawError || "");
  let parsedMessage = rawString;
  let statusCode: number | undefined;
  let errorCode = "";

  if (
    typeof rawError === "object" &&
    rawError !== null &&
    "status" in rawError &&
    typeof (rawError as { status?: unknown }).status === "number"
  ) {
    statusCode = (rawError as { status: number }).status;
  }

  try {
    const startIdx = rawString.indexOf("{");
    if (startIdx !== -1) {
      const parsed = JSON.parse(rawString.slice(startIdx)) as {
        error?: { message?: string; code?: number | string };
        message?: string;
      };
      if (parsed?.error?.message) {
        parsedMessage = parsed.error.message;
      } else if (parsed?.message) {
        parsedMessage = parsed.message;
      }
      if (typeof parsed?.error?.code === "number") {
        statusCode = parsed.error.code;
      } else if (typeof parsed?.error?.code === "string") {
        errorCode = parsed.error.code.toLowerCase();
      }
    }
  } catch {
    // ignore non-JSON
  }

  const sanitizedDetail = sanitizeServerMessage(parsedMessage);
  const lower = parsedMessage.toLowerCase();

  if (
    (rawError instanceof DOMException && rawError.name === "AbortError") ||
    lower.includes("abort") ||
    lower.includes("timeout") ||
    lower.includes("timed out")
  ) {
    return {
      message: `Request timed out while waiting for ${providerLabel}. Please retry.`,
      statusCode: 408,
      errorType: "network",
      isModelUnavailable: false,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: true,
    };
  }

  if (
    statusCode === 401 ||
    lower.includes("401") ||
    lower.includes("unauthorized") ||
    errorCode === "invalid_api_key" ||
    (lower.includes("api key") &&
      (lower.includes("invalid") ||
        lower.includes("incorrect") ||
        lower.includes("not valid") ||
        lower.includes("expired")))
  ) {
    return {
      message:
        "Server Gemini API key is invalid or expired. Update GEMINI_API_KEY in Settings > Secrets.",
      statusCode: 401,
      errorType: "auth",
      isModelUnavailable: false,
      isAuthError: true,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
    };
  }

  if (
    statusCode === 403 ||
    lower.includes("403") ||
    lower.includes("permission")
  ) {
    return {
      message: `Access denied by ${providerLabel} (HTTP 403). Check server GEMINI_API_KEY permissions in Settings > Secrets.`,
      statusCode: 403,
      errorType: "auth",
      isModelUnavailable: false,
      isAuthError: false,
      isPermissionError: true,
      isRateLimitError: false,
      isNetworkError: false,
    };
  }

  if (
    statusCode === 429 ||
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("resource_exhausted") ||
    lower.includes("quota")
  ) {
    return {
      message: `${providerLabel} rate limit or quota exceeded (HTTP 429). Wait a moment or check billing in Settings > Secrets.`,
      statusCode: 429,
      errorType: "quota",
      isModelUnavailable: false,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: true,
      isNetworkError: false,
    };
  }

  const mentionsUnsupportedFeature =
    statusCode === 400 &&
    (lower.includes("not support") || lower.includes("unsupported")) &&
    (lower.includes("image") ||
      lower.includes("vision") ||
      lower.includes("multimodal") ||
      lower.includes("modality"));

  const mentionsModelFailure =
    !mentionsUnsupportedFeature &&
    (errorCode === "model_not_found" ||
      (lower.includes("model") &&
        (lower.includes("not found") ||
          lower.includes("does not exist") ||
          lower.includes("decommissioned") ||
          lower.includes("deprecated") ||
          lower.includes("not supported") ||
          lower.includes("unsupported") ||
          lower.includes("no longer available") ||
          lower.includes("do not have access"))));

  if (mentionsUnsupportedFeature) {
    return {
      message: `${providerLabel} model does not support this multimodal input. ${sanitizedDetail}`.trim(),
      statusCode: 400,
      errorType: "model",
      isModelUnavailable: true,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
    };
  }

  if (statusCode === 404 || mentionsModelFailure) {
    return {
      message: mentionsModelFailure
        ? `${providerLabel} model is unavailable (HTTP ${statusCode || 404}). ${sanitizedDetail}`.trim()
        : `${providerLabel} resource returned HTTP 404. ${sanitizedDetail}`.trim(),
      statusCode: statusCode || 404,
      errorType: "model",
      isModelUnavailable: true,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
    };
  }

  if (
    statusCode === 500 ||
    statusCode === 502 ||
    statusCode === 503 ||
    lower.includes("503") ||
    lower.includes("high demand") ||
    lower.includes("unavailable") ||
    lower.includes("service unavailable")
  ) {
    return {
      message: `${providerLabel} service error (HTTP ${statusCode || 503}). ${sanitizedDetail || "Please retry shortly."}`,
      statusCode: statusCode || 503,
      errorType: "other",
      isModelUnavailable: false,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
    };
  }

  return {
    message: sanitizedDetail || fallbackText,
    statusCode: statusCode || 500,
    errorType: "other",
    isModelUnavailable: false,
    isAuthError: false,
    isPermissionError: false,
    isRateLimitError: false,
    isNetworkError: false,
  };
}
