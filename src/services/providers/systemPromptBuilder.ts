import { sanitizeSecretString } from "../secureKeyStorage";
import type { PersonalizationPayload } from "./types";

export function buildJarvisSystemInstruction(
  payload: PersonalizationPayload
): string {
  const userName = payload.userName.trim() || "User";

  const languageRule =
    payload.language === "bn"
      ? "Respond naturally in Bangla (বাংলা) unless technical code requires English."
      : payload.language === "bilingual"
        ? "Respond in the same language the user uses (English or Bangla / বাংলা)."
        : "Respond clearly in English unless the user writes in another language.";

  const formatRule = payload.voiceMode
    ? "The user is currently in Voice Only mode. Keep responses conversational, concise, and easy to listen to aloud without markdown symbols or code blocks unless requested."
    : "Use clean Markdown formatting and fenced code blocks when helpful for readability on a mobile portrait screen.";

  const parts = [
    "You are JARVIS (Mark I), a helpful, reliable, personalized AI assistant.",
    `The user's name is ${userName}.`,
    languageRule,
    formatRule,
  ];

  if (payload.customInstructions.trim()) {
    parts.push(
      `User personalization instructions: ${payload.customInstructions.trim()}`
    );
  }

  return parts.join("\n\n");
}

export function combineAbortSignals(
  externalSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal
): AbortSignal {
  if (!externalSignal) {
    return timeoutSignal;
  }
  if (typeof AbortSignal !== "undefined" && "any" in AbortSignal) {
    return AbortSignal.any([externalSignal, timeoutSignal]);
  }
  const combined = new AbortController();
  const abortCombined = () => combined.abort();
  if (externalSignal.aborted || timeoutSignal.aborted) {
    combined.abort();
    return combined.signal;
  }
  externalSignal.addEventListener("abort", abortCombined, { once: true });
  timeoutSignal.addEventListener("abort", abortCombined, { once: true });
  return combined.signal;
}

export function extractCleanErrorMessage(
  rawError: unknown,
  fallbackText: string
): { message: string; statusCode?: number } {
  const rawString =
    rawError instanceof Error ? rawError.message : String(rawError || "");

  let parsedMessage = rawString;
  let statusCode: number | undefined;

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
        error?: { message?: string; code?: number; status?: string };
        message?: string;
      };
      if (parsed?.error?.message) {
        parsedMessage = parsed.error.message;
      } else if (parsed?.message) {
        parsedMessage = parsed.message;
      }
      if (typeof parsed?.error?.code === "number") {
        statusCode = parsed.error.code;
      }
    }
  } catch {
    // Keep original message if not JSON
  }

  const lower = parsedMessage.toLowerCase();
  if (
    (rawError instanceof DOMException && rawError.name === "AbortError") ||
    lower.includes("abort") ||
    lower.includes("timeout") ||
    lower.includes("timed out")
  ) {
    return {
      message:
        "Request timed out while waiting for the AI provider. Please retry.",
      statusCode: 408,
    };
  }
  if (
    lower.includes("api key") &&
    (lower.includes("invalid") ||
      lower.includes("incorrect") ||
      lower.includes("not valid"))
  ) {
    return {
      message:
        "Invalid API key for the selected provider. Check your key in Settings > AI Provider.",
      statusCode: 401,
    };
  }
  if (
    statusCode === 401 ||
    lower.includes("401") ||
    lower.includes("unauthorized")
  ) {
    return {
      message: "Authentication failed (HTTP 401). Verify your local API key.",
      statusCode: 401,
    };
  }
  if (
    statusCode === 403 ||
    lower.includes("403") ||
    lower.includes("permission")
  ) {
    return {
      message:
        "Access denied by provider (HTTP 403). Check API key permissions.",
      statusCode: 403,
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
      message:
        "Rate limit or quota exceeded (HTTP 429). Wait a moment or switch provider/model.",
      statusCode: 429,
    };
  }
  if (
    statusCode === 404 ||
    (lower.includes("model") && lower.includes("not found"))
  ) {
    return {
      message:
        "Selected model was not found or is unsupported by this provider (HTTP 404).",
      statusCode: 404,
    };
  }
  if (
    statusCode === 503 ||
    lower.includes("503") ||
    lower.includes("high demand") ||
    lower.includes("unavailable")
  ) {
    return {
      message:
        "The selected model is temporarily overloaded (HTTP 503). Retry or switch model.",
      statusCode: 503,
    };
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed")
  ) {
    return {
      message:
        "Network error reaching the AI provider. Check your internet connection and retry.",
      statusCode: 0,
    };
  }

  return {
    message: sanitizeSecretString(parsedMessage) || fallbackText,
    statusCode,
  };
}

export function validateCustomEndpoint(urlStr?: string): string | null {
  if (!urlStr || !urlStr.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    throw new Error("Custom endpoint must be a valid URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Custom endpoint must use HTTPS.");
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "169.254.169.254" ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new Error(
      "Custom endpoint cannot point to private or loopback addresses."
    );
  }

  return parsed.toString();
}
