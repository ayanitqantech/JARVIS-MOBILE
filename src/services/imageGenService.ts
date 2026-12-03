import type {
  ChatAttachment,
  CloudflareAuthMode,
  GeneratedMediaItem,
  ImageAspectRatio,
  ImageGenSlotId,
  ImageProviderId,
  ImageQualityTier,
  ImageSlotValidationStatus,
} from "../types/jarvis";
import { apiFetch, parseApiErrorResponse } from "./apiClient";
import {
  extractDataUrlParts,
  validateBase64ImageIntegrity,
} from "./fileProcessor";
import { getCapabilityDefaults, getImageFileSettings, saveImageFileSettings } from "./localAccountStore";
import {
  getLatestThreadGeneratedMedia,
  getThreadImageInteractionState,
  saveGeneratedMediaRecord,
  saveThreadImageInteractionState,
} from "./mediaStore";
import { extractCleanErrorMessage } from "./providers/systemPromptBuilder";
import {
  ensureUniversalProvidersInitialized,
  executeUniversalDirectImageGeneration,
  removeProviderKeySlot,
  saveProviderKeySlot,
  updateUniversalProviderInstance,
} from "./providers/universalProviderService";
import {
  recordSlotFailure,
  recordSlotSuccess,
  resetSlotAttention,
} from "./quotaManager";
import {
  getScopedApiKey,
  maskApiKey,
  readUniversalSlotKeyWithStatus,
  removeScopedApiKey,
  sanitizeSecretString,
} from "./secureKeyStorage";

export const DEFAULT_LIGHTWEIGHT_IMAGE_MODEL = "gemini-3.1-flash-lite-image";
export const DEFAULT_CAPABLE_IMAGE_MODEL = "gemini-nano-banana-2.1";

const KNOWN_LIGHTWEIGHT_IMAGE_MODELS = new Set([
  "gemini-3.1-flash-lite-image",
  "gemini-3.1-flash-image",
  "gemini-2.5-flash-image",
  "gemini-2.0-flash-preview-image-generation",
]);

const KNOWN_CAPABLE_IMAGE_MODELS = new Set([
  "gemini-nano-banana-2.1",
  "gemini-3-pro-image",
]);

const EXCLUDED_IMAGE_MODEL_TOKENS = [
  "embed",
  "tts",
  "veo",
  "lyria",
  "transcribe",
  "live",
  "audio",
  "robotics",
  "computer-use",
  "deep-research",
  "decision",
  "genie",
  "imagen",
];

export type ImageErrorCategory =
  | "auth_error"
  | "billing_required"
  | "permission_denied"
  | "model_unavailable"
  | "unsupported_request"
  | "quota_exhausted"
  | "network"
  | "timeout"
  | "temporarily_unavailable"
  | "safety_rejection"
  | "empty_response"
  | "corrupt_image"
  | "interaction_expired"
  | "other";

export interface ClassifiedImageError {
  category: ImageErrorCategory;
  message: string;
  retryableSlotFailover: boolean;
  retryableModelFallback: boolean;
  statusCode?: number;
}

export function classifyImageApiError(
  rawError: unknown,
  label = "Google Gemini Image"
): ClassifiedImageError {
  if (rawError instanceof DOMException && rawError.name === "AbortError") {
    return {
      category: "timeout",
      message: `${label}: Request cancelled or timed out.`,
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: 408,
    };
  }

  const rawMsg =
    rawError instanceof Error ? rawError.message : String(rawError || "");
  const lower = rawMsg.toLowerCase();
  const clean = extractCleanErrorMessage(
    rawError,
    "Image operation failed.",
    label
  );

  if (
    lower.includes("safety") ||
    lower.includes("prohibited") ||
    lower.includes("blocked") ||
    lower.includes("policy") ||
    lower.includes("harm_category") ||
    lower.includes("recitation") ||
    lower.includes("nsfw") ||
    lower.includes("content filter")
  ) {
    return {
      category: "safety_rejection",
      message:
        "Image request was rejected by Gemini safety policies. Rephrase the prompt or use a different reference image.",
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: clean.statusCode,
    };
  }

  if (
    lower.includes("previous_interaction") ||
    (lower.includes("interaction") &&
      (lower.includes("not found") ||
        lower.includes("expired") ||
        lower.includes("does not exist")))
  ) {
    return {
      category: "interaction_expired",
      message: "Previous multi-turn image session expired.",
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: clean.statusCode,
    };
  }

  if (
    lower.includes("billing") ||
    lower.includes("paid tier") ||
    lower.includes("free tier") ||
    lower.includes("billing account")
  ) {
    return {
      category: "billing_required",
      message: `${label}: Billing or paid-tier access is required on the server project for Gemini image generation.`,
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: clean.statusCode || 403,
    };
  }

  if (clean.isAuthError) {
    return {
      category: "auth_error",
      message: sanitizeSecretString(clean.message),
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: 401,
    };
  }

  if (clean.isPermissionError) {
    return {
      category: "permission_denied",
      message: sanitizeSecretString(clean.message),
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: 403,
    };
  }

  if (clean.isRateLimitError) {
    return {
      category: "quota_exhausted",
      message: `${label}: Rate limit or quota exhausted (HTTP 429).`,
      retryableSlotFailover: true,
      retryableModelFallback: false,
      statusCode: 429,
    };
  }

  if (
    clean.statusCode === 408 ||
    lower.includes("timeout") ||
    lower.includes("timed out")
  ) {
    return {
      category: "timeout",
      message: `${label}: Request timed out waiting for image generation.`,
      retryableSlotFailover: true,
      retryableModelFallback: false,
      statusCode: 408,
    };
  }

  if (clean.isNetworkError) {
    return {
      category: "network",
      message: `${label}: Network error connecting to image generation endpoint.`,
      retryableSlotFailover: true,
      retryableModelFallback: false,
      statusCode: 0,
    };
  }

  if (
    clean.isModelUnavailable ||
    lower.includes("not supported for interactions") ||
    lower.includes("response_modalities") ||
    lower.includes("modality")
  ) {
    return {
      category: "model_unavailable",
      message: sanitizeSecretString(clean.message),
      retryableSlotFailover: false,
      retryableModelFallback: true,
      statusCode: clean.statusCode || 404,
    };
  }

  if (
    clean.statusCode === 400 ||
    lower.includes("invalid argument") ||
    lower.includes("unsupported")
  ) {
    return {
      category: "unsupported_request",
      message: sanitizeSecretString(
        clean.message ||
          "The image request parameters are unsupported by this model."
      ),
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: 400,
    };
  }

  if (
    clean.statusCode === 500 ||
    clean.statusCode === 502 ||
    clean.statusCode === 503
  ) {
    return {
      category: "temporarily_unavailable",
      message: `${label}: Image service temporarily unavailable (HTTP ${clean.statusCode}).`,
      retryableSlotFailover: true,
      retryableModelFallback: false,
      statusCode: clean.statusCode,
    };
  }

  return {
    category: "other",
    message: sanitizeSecretString(clean.message),
    retryableSlotFailover: false,
    retryableModelFallback: false,
    statusCode: clean.statusCode,
  };
}

export function isVerifiedImageGenerationModel(raw: {
  name?: string;
  supportedActions?: string[];
}): { valid: boolean; id: string; tier: "lightweight" | "capable" } {
  const id = (raw.name || "").replace(/^models\//, "").trim();
  if (!id) return { valid: false, id: "", tier: "lightweight" };
  const lower = id.toLowerCase();

  if (EXCLUDED_IMAGE_MODEL_TOKENS.some((t) => lower.includes(t))) {
    return { valid: false, id, tier: "lightweight" };
  }

  const actions = Array.isArray(raw.supportedActions)
    ? raw.supportedActions.map((a) => a.toLowerCase())
    : [];
  const supportsAction =
    actions.length === 0 ||
    actions.includes("generatecontent") ||
    actions.includes("createinteraction") ||
    actions.includes("interact");
  if (!supportsAction) {
    return { valid: false, id, tier: "lightweight" };
  }

  if (KNOWN_LIGHTWEIGHT_IMAGE_MODELS.has(lower)) {
    return { valid: true, id, tier: "lightweight" };
  }
  if (KNOWN_CAPABLE_IMAGE_MODELS.has(lower)) {
    return { valid: true, id, tier: "capable" };
  }

  const isGeminiImageFamily =
    lower.startsWith("gemini-") &&
    (lower.includes("flash-lite-image") ||
      lower.includes("flash-image") ||
      lower.includes("pro-image") ||
      lower.includes("nano-banana") ||
      lower.includes("image-generation"));

  if (!isGeminiImageFamily) {
    return { valid: false, id, tier: "lightweight" };
  }

  const tier =
    lower.includes("pro") || lower.includes("nano-banana")
      ? "capable"
      : "lightweight";
  return { valid: true, id, tier };
}

export function discoverImageModelsFromList(
  rawModels: Array<{ name?: string; supportedActions?: string[] }>
): Array<{ id: string; tier: "lightweight" | "capable" }> {
  const seen = new Set<string>();
  const verified: Array<{ id: string; tier: "lightweight" | "capable" }> = [];
  for (const m of rawModels) {
    const check = isVerifiedImageGenerationModel(m);
    if (check.valid && !seen.has(check.id)) {
      seen.add(check.id);
      verified.push({ id: check.id, tier: check.tier });
    }
  }
  return verified;
}

export function selectImageModelOrder(params: {
  discoveredModels: Array<{ id: string; tier: "lightweight" | "capable" }>;
  mode: "generate" | "edit" | "variation";
  referenceCount: number;
  rejectedModels?: ReadonlySet<string>;
}): string[] {
  const { discoveredModels, mode, referenceCount, rejectedModels } = params;
  const preferCapable = mode === "edit" && referenceCount >= 2;

  const scoreModel = (id: string, tier: "lightweight" | "capable"): number => {
    const lower = id.toLowerCase();
    if (preferCapable) {
      if (lower.includes("nano-banana-2.1")) return 120;
      if (lower.includes("pro-image")) return 110;
      if (tier === "capable") return 100;
      if (lower.includes("3.1-flash-image")) return 85;
      if (lower.includes("3.1-flash-lite-image")) return 80;
      return 60;
    }
    if (lower.includes("3.1-flash-lite-image")) return 120;
    if (lower.includes("3.1-flash-image")) return 105;
    if (lower.includes("flash-image")) return 95;
    if (lower.includes("nano-banana-2.1")) return 80;
    if (lower.includes("pro-image")) return 75;
    return tier === "lightweight" ? 70 : 60;
  };

  const candidates = discoveredModels
    .filter((m) => !(rejectedModels && rejectedModels.has(m.id)))
    .map((m) => ({
      id: m.id,
      score: scoreModel(m.id, m.tier),
    }))
    .sort((a, b) => b.score - a.score)
    .map((m) => m.id);

  const defaults = preferCapable
    ? [DEFAULT_CAPABLE_IMAGE_MODEL, DEFAULT_LIGHTWEIGHT_IMAGE_MODEL]
    : [DEFAULT_LIGHTWEIGHT_IMAGE_MODEL, DEFAULT_CAPABLE_IMAGE_MODEL];

  for (const def of defaults) {
    if (!candidates.includes(def) && !(rejectedModels && rejectedModels.has(def))) {
      candidates.push(def);
    }
  }

  return candidates;
}

export interface ServerImageStatusView {
  configured: boolean;
  validationStatus: ImageSlotValidationStatus;
  discoveredImageModels: string[];
  generationTestedAtMs: number | null;
  lastStatusMessage: string;
}

export interface UnifiedImageProviderStatus {
  googleGemini: ServerImageStatusView;
  cloudflare: {
    serverConfigured: boolean;
    customEndpointConfigured: boolean;
    freeTierNote: string;
    hasByokToken: boolean;
    maskedByokToken: string;
  };
}

export async function getServerImageGenStatus(): Promise<ServerImageStatusView> {
  try {
    const res = await apiFetch("/api/gemini/image/status", { method: "GET" });
    if (!res.ok) {
      const err = await parseApiErrorResponse(
        res,
        "Unable to read server Gemini Image status."
      );
      return {
        configured: false,
        validationStatus:
          err.statusCode === 503 ? "missing_key" : "temporarily_unavailable",
        discoveredImageModels: [],
        generationTestedAtMs: null,
        lastStatusMessage: err.message,
      };
    }

    const data = (await res.json()) as {
      configured?: boolean;
      discoveredImageModels?: string[];
      generationTestedAtMs?: number | null;
    };
    const configured = Boolean(data.configured);
    const models = Array.isArray(data.discoveredImageModels)
      ? data.discoveredImageModels
      : [];
    const testedAt =
      typeof data.generationTestedAtMs === "number"
        ? data.generationTestedAtMs
        : null;

    let validationStatus: ImageSlotValidationStatus = "key_authenticated";
    let lastStatusMessage =
      "Handled on server via Gemini Interactions API. Tap Verify Models to check available image models.";

    if (!configured) {
      validationStatus = "missing_key";
      lastStatusMessage =
        "Server GEMINI_API_KEY is not configured yet in Settings > Secrets.";
    } else if (testedAt) {
      validationStatus = "generation_tested";
      lastStatusMessage = `Server generation verified (${models[0] || DEFAULT_LIGHTWEIGHT_IMAGE_MODEL}).`;
    } else if (models.length > 0) {
      validationStatus = "image_model_available";
      lastStatusMessage = `Server image model available: ${models[0]}.`;
    }

    return {
      configured,
      validationStatus,
      discoveredImageModels: models,
      generationTestedAtMs: testedAt,
      lastStatusMessage,
    };
  } catch (err) {
    return {
      configured: false,
      validationStatus: "temporarily_unavailable",
      discoveredImageModels: [],
      generationTestedAtMs: null,
      lastStatusMessage:
        err instanceof Error
          ? sanitizeSecretString(err.message)
          : "Unable to check server image status.",
    };
  }
}

async function resolveCloudflareByokToken(uid: string): Promise<string> {
  try {
    const providers = await ensureUniversalProvidersInitialized(uid);
    const cfInst = providers.find((p) => p.instanceId === "cloudflare");
    if (cfInst) {
      const enabledSlots = [...(cfInst.keySlots || [])]
        .filter((s) => s.enabled)
        .sort((a, b) => {
          if (a.slotId === cfInst.activeSlotId && b.slotId !== cfInst.activeSlotId) {
            return -1;
          }
          if (b.slotId === cfInst.activeSlotId && a.slotId !== cfInst.activeSlotId) {
            return 1;
          }
          return (a.priority || 99) - (b.priority || 99);
        });
      for (const slot of enabledSlots) {
        const res = await readUniversalSlotKeyWithStatus(uid, "cloudflare", slot.slotId);
        if (res.value.trim()) {
          return res.value.trim();
        }
      }
    }
  } catch {
    // Fall back safely to scoped legacy token read
  }
  return (await getScopedApiKey(uid, "cloudflare_api_token")).trim();
}

export async function fetchUnifiedImageStatus(
  uid: string
): Promise<UnifiedImageProviderStatus> {
  const [gemini, byokToken] = await Promise.all([
    getServerImageGenStatus(),
    resolveCloudflareByokToken(uid),
  ]);

  let serverConfigured = false;
  let customEndpointConfigured = false;
  let freeTierNote = "Cloudflare Workers AI · 10,000 free Neurons/day";

  try {
    const res = await apiFetch("/api/image/status", { method: "GET" });
    if (res.ok) {
      const payload = (await res.json()) as {
        providers?: {
          cloudflare?: {
            serverConfigured?: boolean;
            customEndpointConfigured?: boolean;
            freeTierNote?: string;
          };
        };
      };
      const cf = payload.providers?.cloudflare;
      if (cf) {
        serverConfigured = Boolean(cf.serverConfigured);
        customEndpointConfigured = Boolean(cf.customEndpointConfigured);
        if (cf.freeTierNote) freeTierNote = cf.freeTierNote;
      }
    }
  } catch {
    // Non-fatal fallback
  }

  return {
    googleGemini: gemini,
    cloudflare: {
      serverConfigured,
      customEndpointConfigured,
      freeTierNote,
      hasByokToken: Boolean(byokToken.trim()),
      maskedByokToken: maskApiKey(byokToken),
    },
  };
}

export async function saveCloudflareConfig(params: {
  uid: string;
  authMode?: CloudflareAuthMode;
  accountId?: string;
  apiToken?: string;
  workerUrl?: string;
}): Promise<{ maskedToken: string; hasToken: boolean }> {
  const { uid, authMode, accountId, apiToken, workerUrl } = params;
  saveImageFileSettings(uid, {
    ...(authMode !== undefined ? { cloudflareAuthMode: authMode } : {}),
    ...(accountId !== undefined ? { cloudflareAccountId: accountId.trim() } : {}),
    ...(workerUrl !== undefined ? { cloudflareWorkerUrl: workerUrl.trim() } : {}),
  });
  if (accountId !== undefined) {
    await updateUniversalProviderInstance(uid, "cloudflare", {
      accountId: accountId.trim(),
    }).catch(() => undefined);
  }
  if (typeof apiToken === "string" && apiToken.trim()) {
    await saveProviderKeySlot(uid, "cloudflare", {
      slotId: "primary",
      label: "Primary Key",
      apiKey: apiToken.trim(),
      makePrimary: true,
    });
  }
  const current = await resolveCloudflareByokToken(uid);
  return {
    hasToken: Boolean(current.trim()),
    maskedToken: maskApiKey(current),
  };
}

export async function clearCloudflareToken(uid: string): Promise<void> {
  const providers = await ensureUniversalProvidersInitialized(uid);
  const cfInst = providers.find((p) => p.instanceId === "cloudflare");
  if (cfInst) {
    for (const slot of cfInst.keySlots || []) {
      await removeProviderKeySlot(uid, "cloudflare", slot.slotId).catch(() => undefined);
    }
  }
  await removeScopedApiKey(uid, "cloudflare_api_token");
  resetSlotAttention(uid, "cloudflare_image");
}

export async function testCloudflareConnection(params: {
  uid: string;
  authMode?: CloudflareAuthMode;
  accountId?: string;
  apiToken?: string;
  workerUrl?: string;
}): Promise<{
  ok: boolean;
  latencyMs: number;
  message: string;
}> {
  const start = Date.now();
  const settings = getImageFileSettings(params.uid);
  const authMode = params.authMode || settings.cloudflareAuthMode;
  const storedToken =
    authMode === "byok_keystore"
      ? params.apiToken?.trim() || (await resolveCloudflareByokToken(params.uid))
      : undefined;

  try {
    const res = await apiFetch("/api/image/test", {
      method: "POST",
      body: JSON.stringify({
        providerId: "cloudflare",
        authMode,
        accountId: params.accountId ?? settings.cloudflareAccountId,
        apiToken: storedToken,
        workerUrl: params.workerUrl ?? settings.cloudflareWorkerUrl,
      }),
    });

    if (!res.ok) {
      const err = await parseApiErrorResponse(
        res,
        "Cloudflare Workers AI connection test failed."
      );
      recordSlotFailure(params.uid, "cloudflare_image", {
        errorType: err.errorType === "quota" ? "quota" : err.errorType === "auth" ? "auth" : "other",
        message: err.message,
      });
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: err.message,
      };
    }

    const data = (await res.json()) as {
      ok: boolean;
      latencyMs: number;
      message: string;
    };
    if (data.ok) {
      resetSlotAttention(params.uid, "cloudflare_image");
      recordSlotSuccess(params.uid, "cloudflare_image");
    } else {
      recordSlotFailure(params.uid, "cloudflare_image", {
        errorType: data.message.toLowerCase().includes("429")
          ? "quota"
          : data.message.toLowerCase().includes("auth") ||
              data.message.toLowerCase().includes("token")
            ? "auth"
            : "other",
        message: data.message,
      });
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message:
        err instanceof Error
          ? sanitizeSecretString(err.message)
          : "Cloudflare Workers AI connection test failed.",
    };
  }
}

export async function verifyServerImageGenModels(uid: string): Promise<{
  ok: boolean;
  latencyMs: number;
  validationStatus: ImageSlotValidationStatus;
  discoveredModels: string[];
  message: string;
}> {
  const start = Date.now();
  try {
    const res = await apiFetch("/api/gemini/image/test", { method: "POST" });
    if (!res.ok) {
      const err = await parseApiErrorResponse(
        res,
        "Server Gemini Image verification failed."
      );
      return {
        ok: false,
        latencyMs: Date.now() - start,
        validationStatus:
          err.statusCode === 503
            ? "missing_key"
            : err.errorType === "auth"
              ? "auth_error"
              : err.errorType === "quota"
                ? "quota_exhausted"
                : "temporarily_unavailable",
        discoveredModels: [],
        message: err.message,
      };
    }

    const data = (await res.json()) as {
      ok: boolean;
      latencyMs: number;
      validationStatus: ImageSlotValidationStatus;
      discoveredModels: string[];
      message: string;
    };

    if (data.ok) {
      resetSlotAttention(uid, "gemini_image_primary");
      recordSlotSuccess(uid, "gemini_image_primary");
    } else {
      recordSlotFailure(uid, "gemini_image_primary", {
        errorType:
          data.validationStatus === "quota_exhausted"
            ? "quota"
            : data.validationStatus === "auth_error" ||
                data.validationStatus === "billing_required"
              ? "auth"
              : "other",
        message: data.message,
      });
    }

    return data;
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      validationStatus: "temporarily_unavailable",
      discoveredModels: [],
      message:
        err instanceof Error
          ? sanitizeSecretString(err.message)
          : "Server Gemini Image verification failed.",
    };
  }
}

export async function runPaidServerImageGenTest(uid: string): Promise<{
  ok: boolean;
  latencyMs: number;
  modelId?: string;
  message: string;
}> {
  const start = Date.now();
  try {
    const res = await apiFetch("/api/gemini/image/test-paid", {
      method: "POST",
    });
    if (!res.ok) {
      const err = await parseApiErrorResponse(
        res,
        "Live server image generation test failed."
      );
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: err.message,
      };
    }

    const data = (await res.json()) as {
      ok: boolean;
      latencyMs: number;
      modelId?: string;
      message: string;
    };

    if (data.ok) {
      resetSlotAttention(uid, "gemini_image_primary");
      recordSlotSuccess(uid, "gemini_image_primary");
    } else {
      recordSlotFailure(uid, "gemini_image_primary", {
        errorType: data.message.includes("429") ? "quota" : "other",
        message: data.message,
      });
    }

    return data;
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message:
        err instanceof Error
          ? sanitizeSecretString(err.message)
          : "Live server image generation test failed.",
    };
  }
}

export interface ImageGenerationResult {
  media: GeneratedMediaItem;
  mediaList?: GeneratedMediaItem[];
  caption: string;
  providerId: ImageProviderId;
  slotId: ImageGenSlotId | "cloudflare_image" | string;
  modelId: string;
  interactionId?: string;
  mode: "generate" | "edit" | "variation";
  fallbackUsed: boolean;
  attemptedSlots: Array<ImageGenSlotId | "cloudflare_image" | string>;
}

function mapUniversalProviderTypeToImageProviderId(raw?: string): ImageProviderId | null {
  switch (raw) {
    case "gemini":
    case "google_gemini":
      return "google_gemini";
    case "cloudflare":
      return "cloudflare";
    case "openrouter":
    case "openai":
    case "together":
    case "fireworks":
    case "huggingface":
    case "pollinations":
    case "custom_http":
      return raw;
    case "openai_compatible":
      return "openai";
    default:
      return null;
  }
}

export async function generateImageWithSlots(params: {
  uid: string;
  threadId?: string;
  messageId?: string;
  prompt: string;
  attachments?: ChatAttachment[];
  mode?: "generate" | "edit" | "variation";
  aspectRatio?: ImageAspectRatio;
  providerId?: ImageProviderId;
  instanceId?: string;
  modelId?: string;
  quality?: ImageQualityTier;
  numberOfImages?: number;
  signal?: AbortSignal;
}): Promise<ImageGenerationResult> {
  const {
    uid,
    threadId,
    messageId,
    prompt,
    attachments = [],
    signal,
  } = params;

  const savedPrefs = getImageFileSettings(uid);
  const capDefaults = getCapabilityDefaults(uid);
  const imgBinding = capDefaults.image_generation;

  const resolvedInstanceId =
    params.instanceId ||
    (params.providerId
      ? params.providerId === "google_gemini"
        ? "gemini"
        : params.providerId
      : savedPrefs.imageGenInstanceId || imgBinding?.providerInstanceId || savedPrefs.imageGenProvider);

  const mappedFromBinding = mapUniversalProviderTypeToImageProviderId(
    imgBinding?.providerInstanceId
  );
  const targetProvider: ImageProviderId =
    params.providerId ||
    savedPrefs.imageGenProvider ||
    mappedFromBinding ||
    "cloudflare";

  const targetQuality: ImageQualityTier =
    params.quality || savedPrefs.imageGenQuality || "balanced";
  const aspectRatio: ImageAspectRatio =
    params.aspectRatio || savedPrefs.defaultAspectRatio || "1:1";
  const requestedCount = Math.min(Math.max(Number(params.numberOfImages) || 1, 1), 4);
  const requestedModelId =
    params.modelId ||
    (params.providerId && params.providerId !== savedPrefs.imageGenProvider
      ? undefined
      : savedPrefs.imageGenModelId || imgBinding?.modelId);

  const imageAttachments = attachments.filter(
    (a) => a.kind === "image" && (a.base64Data || a.previewDataUrl)
  );

  let mode: "generate" | "edit" | "variation" =
    params.mode || (imageAttachments.length > 0 ? "edit" : "generate");

  let threadPreviousInteractionId: string | undefined;
  let threadPriorMedia: GeneratedMediaItem | null = null;

  if (threadId && imageAttachments.length === 0 && mode !== "generate") {
    const threadState = await getThreadImageInteractionState(uid, threadId);
    threadPriorMedia = await getLatestThreadGeneratedMedia(uid, threadId);
    if (
      targetProvider === "google_gemini" &&
      threadState?.lastInteractionId
    ) {
      threadPreviousInteractionId = threadState.lastInteractionId;
    } else if (
      targetProvider === "google_gemini" &&
      threadPriorMedia?.interactionId
    ) {
      threadPreviousInteractionId = threadPriorMedia.interactionId;
    }
    if (threadPriorMedia || threadPreviousInteractionId) {
      mode = "edit";
    }
  } else if (
    threadId &&
    imageAttachments.length === 0 &&
    mode === "edit"
  ) {
    threadPriorMedia = await getLatestThreadGeneratedMedia(uid, threadId);
  }

  const serializedAttachments = imageAttachments
    .map((att) => {
      const base64Data =
        att.base64Data ||
        (att.previewDataUrl
          ? extractDataUrlParts(att.previewDataUrl).base64Data
          : "");
      return {
        mimeType: att.mimeType || "image/png",
        base64Data,
      };
    })
    .filter((att) => Boolean(att.base64Data));

  let fallbackImage: { mimeType: string; base64Data: string } | undefined;
  if (
    mode === "edit" &&
    serializedAttachments.length === 0 &&
    threadPriorMedia?.dataUrl
  ) {
    const parsedPrior = extractDataUrlParts(threadPriorMedia.dataUrl);
    if (parsedPrior.base64Data) {
      fallbackImage = {
        mimeType:
          parsedPrior.mimeType || threadPriorMedia.mimeType || "image/png",
        base64Data: parsedPrior.base64Data,
      };
    }
  }

  const executeSingleProvider = async (
    providerToUse: ImageProviderId,
    modelOverride?: string
  ): Promise<{
    payload: {
      dataUrl?: string;
      mimeType?: string;
      caption?: string;
      modelId?: string;
      interactionId?: string;
      mode?: "generate" | "edit" | "variation";
      aspectRatio?: ImageAspectRatio;
    };
    slotId: ImageGenSlotId | "cloudflare_image";
  }> => {
    const slotId: ImageGenSlotId | "cloudflare_image" =
      providerToUse === "cloudflare" ? "cloudflare_image" : "gemini_image_primary";

    const endpoint =
      providerToUse === "cloudflare"
        ? "/api/image/generate"
        : "/api/gemini/image/generate";

    const bodyPayload: Record<string, unknown> = {
      prompt: prompt.slice(0, 2000).trim(),
      attachments: serializedAttachments,
      mode,
      aspectRatio,
      quality: targetQuality,
      ...(modelOverride ? { modelId: modelOverride } : {}),
    };

    if (providerToUse === "cloudflare") {
      bodyPayload.providerId = "cloudflare";
      bodyPayload.cloudflareAuthMode = savedPrefs.cloudflareAuthMode;
      if (savedPrefs.cloudflareAccountId) {
        bodyPayload.cloudflareAccountId = savedPrefs.cloudflareAccountId;
      }
      if (savedPrefs.cloudflareWorkerUrl) {
        bodyPayload.cloudflareWorkerUrl = savedPrefs.cloudflareWorkerUrl;
      }
      if (savedPrefs.cloudflareAuthMode === "byok_keystore") {
        const cfToken = await resolveCloudflareByokToken(uid);
        if (!cfToken.trim()) {
          throw new Error(
            "Cloudflare API token is missing from device Keystore. Add it in Settings > AI Providers & Models."
          );
        }
        bodyPayload.cloudflareApiToken = cfToken.trim();
      }
      if (fallbackImage) {
        bodyPayload.fallbackImage = fallbackImage;
      }
    } else {
      if (threadPreviousInteractionId) {
        bodyPayload.previousInteractionId = threadPreviousInteractionId;
      }
      if (fallbackImage) {
        bodyPayload.fallbackImage = fallbackImage;
      }
    }

    const res = await apiFetch(endpoint, {
      method: "POST",
      signal,
      body: JSON.stringify(bodyPayload),
    });

    if (!res.ok) {
      const parsedErr = await parseApiErrorResponse(
        res,
        providerToUse === "cloudflare"
          ? "Cloudflare Workers AI image generation failed."
          : "Server Gemini Image generation failed."
      );
      recordSlotFailure(uid, slotId, {
        errorType:
          parsedErr.errorType === "quota"
            ? "quota"
            : parsedErr.errorType === "auth"
              ? "auth"
              : "other",
        message: parsedErr.message,
      });
      const errObj = new Error(sanitizeSecretString(parsedErr.message)) as Error & {
        errorType?: string;
        statusCode?: number;
      };
      errObj.errorType = parsedErr.errorType;
      errObj.statusCode = parsedErr.statusCode;
      throw errObj;
    }

    const payload = (await res.json()) as {
      dataUrl?: string;
      mimeType?: string;
      caption?: string;
      modelId?: string;
      interactionId?: string;
      mode?: "generate" | "edit" | "variation";
      aspectRatio?: ImageAspectRatio;
    };

    return { payload, slotId };
  };

  const isServerManagedImageProvider =
    (targetProvider === "cloudflare" || targetProvider === "google_gemini") &&
    (resolvedInstanceId === "cloudflare" ||
      resolvedInstanceId === "gemini" ||
      resolvedInstanceId === "google_gemini");

  if (!isServerManagedImageProvider) {
    const universalInstanceId =
      resolvedInstanceId === "google_gemini" ? "gemini" : resolvedInstanceId;
    const referenceImage =
      serializedAttachments[0] || fallbackImage || undefined;

    const directResult = await executeUniversalDirectImageGeneration({
      uid,
      instanceId: universalInstanceId,
      modelId: requestedModelId,
      prompt: prompt.slice(0, 2000).trim(),
      aspectRatio,
      quality: targetQuality,
      numberOfImages: requestedCount,
      referenceImage,
      signal,
    });

    const resolvedMode = mode;
    const savedMediaList: GeneratedMediaItem[] = [];
    for (let i = 0; i < directResult.images.length; i += 1) {
      const img = directResult.images[i];
      const parts = extractDataUrlParts(img.dataUrl);
      const mediaId = `img_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
      const item: GeneratedMediaItem = {
        id: mediaId,
        kind: "image",
        mimeType: img.mimeType || parts.mimeType || "image/png",
        dataUrl: img.dataUrl,
        promptSummary: prompt.trim().slice(0, 140),
        createdAtMs: Date.now(),
        slotId: `${directResult.instanceId}:${directResult.slotId}`,
        modelId: directResult.modelId,
        threadId,
        messageId,
        mode: resolvedMode,
        aspectRatio,
      };
      await saveGeneratedMediaRecord(uid, item);
      savedMediaList.push(item);
    }

    const actionVerb =
      resolvedMode === "edit"
        ? "Edited"
        : resolvedMode === "variation"
          ? "Created variation"
          : savedMediaList.length > 1
            ? `Generated ${savedMediaList.length} images`
            : "Generated";

    return {
      media: savedMediaList[0],
      mediaList: savedMediaList,
      caption: `${actionVerb} with ${directResult.providerLabel} (${directResult.modelId}).`,
      providerId: targetProvider,
      slotId: `${directResult.instanceId}:${directResult.slotId}`,
      modelId: directResult.modelId,
      mode: resolvedMode,
      fallbackUsed: false,
      attemptedSlots: [`${directResult.instanceId}:${directResult.slotId}`],
    };
  }

  const attemptedSlots: Array<ImageGenSlotId | "cloudflare_image"> = [];
  let activeProviderUsed: ImageProviderId = targetProvider;
  let fallbackUsed = false;

  try {
    let execRes: Awaited<ReturnType<typeof executeSingleProvider>>;
    try {
      attemptedSlots.push(
        targetProvider === "cloudflare"
          ? "cloudflare_image"
          : "gemini_image_primary"
      );
      execRes = await executeSingleProvider(targetProvider, requestedModelId);
    } catch (primaryErr) {
      if (primaryErr instanceof DOMException && primaryErr.name === "AbortError") {
        throw primaryErr;
      }
      const typedErr = primaryErr as Error & {
        errorType?: string;
        statusCode?: number;
      };
      const isQuotaOrAuth =
        typedErr.errorType === "quota" ||
        typedErr.errorType === "auth" ||
        typedErr.statusCode === 429 ||
        typedErr.statusCode === 401 ||
        typedErr.statusCode === 403;

      const strictFreeGuard =
        savedPrefs.strictFreeImageProtection ?? imgBinding?.strictFreeOnly ?? true;

      // Never silently switch from Cloudflare free tier to paid Google Gemini on quota/429 or auth errors
      if (
        targetProvider === "cloudflare" &&
        savedPrefs.allowExplicitImageFallback &&
        !strictFreeGuard &&
        !isQuotaOrAuth
      ) {
        attemptedSlots.push("gemini_image_primary");
        activeProviderUsed = "google_gemini";
        fallbackUsed = true;
        execRes = await executeSingleProvider("google_gemini");
      } else {
        throw primaryErr;
      }
    }

    const { payload, slotId } = execRes;
    if (!payload.dataUrl) {
      throw new Error("Server returned an empty image payload.");
    }

    const parts = extractDataUrlParts(payload.dataUrl);
    const integrity = validateBase64ImageIntegrity(
      parts.base64Data,
      parts.mimeType || payload.mimeType
    );
    if (!integrity.valid) {
      throw new Error(
        `Server returned corrupt or unsupported image data: ${integrity.reason}`
      );
    }

    recordSlotSuccess(uid, slotId);

    const validatedDataUrl = `data:${integrity.mimeType};base64,${integrity.base64Data}`;
    const resolvedModelId =
      payload.modelId ||
      requestedModelId ||
      (activeProviderUsed === "cloudflare"
        ? "@cf/black-forest-labs/flux-1-schnell"
        : DEFAULT_LIGHTWEIGHT_IMAGE_MODEL);
    const resolvedMode = payload.mode || mode;
    const mediaId = `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    const media: GeneratedMediaItem = {
      id: mediaId,
      kind: "image",
      mimeType: integrity.mimeType,
      dataUrl: validatedDataUrl,
      promptSummary: prompt.trim().slice(0, 140),
      createdAtMs: Date.now(),
      slotId,
      modelId: resolvedModelId,
      interactionId: payload.interactionId,
      threadId,
      messageId,
      mode: resolvedMode,
      aspectRatio: payload.aspectRatio || aspectRatio,
    };

    await saveGeneratedMediaRecord(uid, media);
    if (threadId && payload.interactionId) {
      await saveThreadImageInteractionState(uid, threadId, {
        lastInteractionId: payload.interactionId,
        lastMediaId: mediaId,
        lastModelId: resolvedModelId,
      });
    }

    const actionVerb =
      resolvedMode === "edit"
        ? "Edited"
        : resolvedMode === "variation"
          ? "Created variation"
          : "Generated";
    const providerLabel =
      activeProviderUsed === "cloudflare"
        ? "Cloudflare Workers AI"
        : "Google Gemini Image";

    return {
      media,
      mediaList: [media],
      caption:
        payload.caption ||
        `${actionVerb} with ${providerLabel} (${resolvedModelId}).`,
      providerId: activeProviderUsed,
      slotId,
      modelId: resolvedModelId,
      interactionId: payload.interactionId,
      mode: resolvedMode,
      fallbackUsed,
      attemptedSlots,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    const msg =
      err instanceof Error
        ? sanitizeSecretString(err.message)
        : "Image generation failed.";
    throw new Error(msg);
  }
}

