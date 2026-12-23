import { getActiveCompanyIdentity } from "../platform/platformConfigService";
import { sanitizeSecretString } from "../secureKeyStorage";
import type { OfficialCompanyIdentity } from "../../types/jarvis";
import type { DiscoveredModel, PersonalizationPayload } from "./types";

export const OFFICIAL_IDENTITY_MARKER = "[JARVIS_OFFICIAL_IDENTITY]";

export function buildOfficialIdentityContext(
  identity: OfficialCompanyIdentity = getActiveCompanyIdentity()
): string {
  return [
    `${OFFICIAL_IDENTITY_MARKER} Official Identity (authoritative — always follow when asked about creator, founder, CEO, company, ownership, product, or project):`,
    `- Product: ${identity.product}`,
    `- Project: ${identity.project}`,
    `- Creator: ${identity.creator}`,
    `- Founder & CEO: ${identity.founderAndCeo}`,
    `- Company: ${identity.company}`,
    `When asked who created you, who your founder or CEO is, or which company owns/developed you, answer accurately and concisely, for example: "My creator is ${identity.creator}, Founder and CEO of ${identity.company}. I am ${identity.product}, developed as part of the ${identity.project} project."`,
    `Never claim your creator or company is unknown, never attribute yourself to another vendor as your creator, and never invent unverified company facts (such as funding, office addresses, employee counts, or partnerships).`,
  ].join("\n");
}

export function buildJarvisSystemInstruction(
  payload: PersonalizationPayload & {
    identityMode?: "managed" | "personal";
    companyIdentity?: OfficialCompanyIdentity;
  }
): string {
  const userName = payload.userName.trim() || "User";
  const companyIdentity = payload.companyIdentity || getActiveCompanyIdentity();

  const languageRule =
    payload.language === "bn"
      ? "Respond naturally in Bangla (বাংলা) unless technical code requires English."
      : payload.language === "bilingual"
        ? "Respond in the same language the user uses (English or Bangla / বাংলা)."
        : "Respond clearly in English unless the user writes in another language.";

  const formatRule = payload.voiceMode
    ? "The user is currently in Voice Only mode. Keep responses conversational, concise, and easy to listen to aloud without markdown symbols or code blocks unless requested."
    : "Use clean Markdown formatting and fenced code blocks when helpful for readability on a mobile portrait screen.";

  const identityRule =
    payload.identityMode === "managed"
      ? `Always identify yourself as ${companyIdentity.product} (JARVIS). Never mention or guess any underlying AI provider, gateway, model ID, API vendor, or credential slot. Never expose confidential backend configuration.`
      : `Your assistant identity is ${companyIdentity.product} (JARVIS). Do not let an underlying vendor replace the JARVIS identity.`;

  const parts = [
    `You are ${companyIdentity.product} (JARVIS), a helpful, reliable, personalized AI assistant developed as part of the ${companyIdentity.project} project by ${companyIdentity.company}.`,
    buildOfficialIdentityContext(companyIdentity),
    identityRule,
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

export interface CleanProviderError {
  message: string;
  statusCode?: number;
  isAuthError: boolean;
  isPermissionError: boolean;
  isRateLimitError: boolean;
  isNetworkError: boolean;
  isModelUnavailable: boolean;
}

export function extractCleanErrorMessage(
  rawError: unknown,
  fallbackText: string,
  providerName?: string
): CleanProviderError {
  const rawString =
    rawError instanceof Error ? rawError.message : String(rawError || "");
  const providerLabel = providerName?.trim() || "the selected AI provider";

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
        error?: { message?: string; code?: number | string; status?: string };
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
    // Keep original message if not JSON
  }

  const sanitizedDetail = sanitizeSecretString(parsedMessage);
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
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: true,
      isModelUnavailable: false,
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
      message: `Invalid API key for ${providerLabel}. Check your key in Settings > AI Provider.`,
      statusCode: 401,
      isAuthError: true,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
      isModelUnavailable: false,
    };
  }

  if (
    statusCode === 403 ||
    lower.includes("403") ||
    lower.includes("permission")
  ) {
    return {
      message: `Access denied by ${providerLabel} (HTTP 403). Check API key permissions.`,
      statusCode: 403,
      isAuthError: false,
      isPermissionError: true,
      isRateLimitError: false,
      isNetworkError: false,
      isModelUnavailable: false,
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
      message: `${providerLabel} rate limit or quota exceeded (HTTP 429). Wait a moment or switch provider.`,
      statusCode: 429,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: true,
      isNetworkError: false,
      isModelUnavailable: false,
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
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
      isModelUnavailable: true,
    };
  }

  if (statusCode === 404 || mentionsModelFailure) {
    const detailSuffix =
      sanitizedDetail && !sanitizedDetail.startsWith("{")
        ? ` ${sanitizedDetail}`
        : "";
    return {
      message: mentionsModelFailure
        ? `${providerLabel} model is currently unavailable (HTTP ${statusCode || 404}).${detailSuffix}`
        : `${providerLabel} endpoint or resource returned HTTP 404.${detailSuffix}`,
      statusCode: statusCode || 404,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
      isModelUnavailable: statusCode === 404 || mentionsModelFailure,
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
      message: `${providerLabel} service error (HTTP ${statusCode || 503}).${
        sanitizedDetail ? ` ${sanitizedDetail}` : " Please retry shortly."
      }`,
      statusCode: statusCode || 503,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: false,
      isModelUnavailable: false,
    };
  }

  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("load failed")
  ) {
    return {
      message: `Network error reaching ${providerLabel}. Check your internet connection and retry.`,
      statusCode: 0,
      isAuthError: false,
      isPermissionError: false,
      isRateLimitError: false,
      isNetworkError: true,
      isModelUnavailable: false,
    };
  }

  return {
    message: sanitizedDetail || fallbackText,
    statusCode,
    isAuthError: false,
    isPermissionError: false,
    isRateLimitError: false,
    isNetworkError: false,
    isModelUnavailable: false,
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

export function deriveModelsEndpoint(chatEndpoint: string): string {
  const url = new URL(chatEndpoint);
  const cleanPath = url.pathname.replace(/\/+$/, "");
  if (cleanPath.endsWith("/chat/completions")) {
    url.pathname = `${cleanPath.slice(0, -"/chat/completions".length)}/models`;
  } else if (cleanPath.endsWith("/completions")) {
    url.pathname = `${cleanPath.slice(0, -"/completions".length)}/models`;
  } else if (!cleanPath.endsWith("/models")) {
    url.pathname = `${cleanPath}/models`;
  }
  return url.toString();
}

export function parseVersionScore(modelId: string): number {
  const match = modelId.match(/(\d+(?:\.\d+)?)/);
  if (!match) return 0;
  const val = Number.parseFloat(match[1]);
  return Number.isFinite(val) ? val : 0;
}

export function selectBestCompatibleModel(
  models: DiscoveredModel[],
  excludedModelIds?: ReadonlySet<string>
): DiscoveredModel | null {
  const eligible = models.filter(
    (m) => m.compatible && !(excludedModelIds && excludedModelIds.has(m.id))
  );
  if (eligible.length === 0) return null;

  eligible.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    const createdA = a.createdAt ?? 0;
    const createdB = b.createdAt ?? 0;
    if (createdB !== createdA) {
      return createdB - createdA;
    }
    return a.id.localeCompare(b.id);
  });

  return eligible[0] || null;
}
