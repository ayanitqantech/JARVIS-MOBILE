import type {
  ImageAspectRatio,
  ImageQualityTier,
  ImageSlotValidationStatus,
} from "../../src/types/jarvis";
import {
  classifyServerGeminiError,
  getServerGeminiClient,
  isServerGeminiConfigured,
  sanitizeServerMessage,
  ServerGeminiError,
} from "./geminiClient";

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

const rejectedServerModels = new Set<string>();
let cachedDiscoveredModels: string[] = [];
let cachedGenerationTestedAtMs: number | null = null;

export interface ServerGenAIClientLike {
  models: {
    list: (params?: Record<string, unknown>) => Promise<
      | AsyncIterable<{
          name?: string;
          supportedActions?: string[];
        }>
      | Array<{ name?: string; supportedActions?: string[] }>
      | { models?: Array<{ name?: string; supportedActions?: string[] }> }
    >;
  };
  interactions: {
    create: (
      params: Record<string, unknown>,
      options?: Record<string, unknown>
    ) => Promise<Record<string, unknown>>;
  };
}

export type ServerImageClientFactory = () => ServerGenAIClientLike;

let customServerImageClientFactory: ServerImageClientFactory | null = null;

export function setServerImageClientFactory(
  factory: ServerImageClientFactory | null
): void {
  customServerImageClientFactory = factory;
  rejectedServerModels.clear();
}

function getClient(): ServerGenAIClientLike {
  if (customServerImageClientFactory) {
    return customServerImageClientFactory();
  }
  return getServerGeminiClient() as unknown as ServerGenAIClientLike;
}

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
  const clean = classifyServerGeminiError(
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
      (lower.includes("expired") ||
        lower.includes("not found") ||
        lower.includes("invalid")))
  ) {
    return {
      category: "interaction_expired",
      message: "Previous image editing session expired; recovering from local reference.",
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: clean.statusCode || 404,
    };
  }

  if (
    lower.includes("billing") ||
    lower.includes("paid tier") ||
    lower.includes("enable billing") ||
    lower.includes("free tier") ||
    lower.includes("not enabled for your project")
  ) {
    return {
      category: "billing_required",
      message: `${label}: Billing or paid-tier access is required on the server's Google Cloud project for Gemini image generation.`,
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: clean.statusCode || 403,
    };
  }

  if (clean.isAuthError) {
    return {
      category: "auth_error",
      message: sanitizeServerMessage(clean.message),
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: 401,
    };
  }

  if (clean.isPermissionError) {
    return {
      category: "permission_denied",
      message: sanitizeServerMessage(clean.message),
      retryableSlotFailover: false,
      retryableModelFallback: false,
      statusCode: 403,
    };
  }

  if (clean.isRateLimitError) {
    return {
      category: "quota_exhausted",
      message: `${label}: Rate limit or quota exceeded (HTTP 429).`,
      retryableSlotFailover: true,
      retryableModelFallback: false,
      statusCode: 429,
    };
  }

  if (clean.isNetworkError) {
    return {
      category: "network",
      message: `${label}: Network error connecting to Gemini Image API.`,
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
      message: sanitizeServerMessage(clean.message),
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
      message: sanitizeServerMessage(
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
      message: `${label}: Gemini Image service temporarily unavailable (HTTP ${clean.statusCode}).`,
      retryableSlotFailover: true,
      retryableModelFallback: false,
      statusCode: clean.statusCode,
    };
  }

  return {
    category: "other",
    message: sanitizeServerMessage(clean.message),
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
  preferredModelId?: string;
}): string[] {
  const {
    discoveredModels,
    mode,
    referenceCount,
    rejectedModels,
    preferredModelId,
  } = params;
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

  const trimmedPreferred = preferredModelId?.trim();
  if (
    trimmedPreferred &&
    isVerifiedImageGenerationModel({ name: trimmedPreferred }).valid &&
    !(rejectedModels && rejectedModels.has(trimmedPreferred))
  ) {
    return [
      trimmedPreferred,
      ...candidates.filter((c) => c !== trimmedPreferred),
    ];
  }

  return candidates;
}

function normalizeImageMimeType(raw?: string): string {
  const lower = (raw || "").trim().toLowerCase();
  if (lower === "image/jpg" || lower === "image/jpeg") return "image/jpeg";
  if (lower === "image/webp") return "image/webp";
  if (lower === "image/png") return "image/png";
  return lower.startsWith("image/") ? lower : "image/png";
}

export function validateServerBase64ImageIntegrity(
  rawBase64: string,
  claimedMimeType?: string
): { valid: boolean; mimeType: string; base64Data: string; reason?: string } {
  const cleaned = rawBase64.replace(/\s+/g, "").trim();
  if (!cleaned || cleaned.length < 32) {
    return {
      valid: false,
      mimeType: normalizeImageMimeType(claimedMimeType),
      base64Data: "",
      reason: "Image payload is empty or truncated.",
    };
  }
  if (!/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return {
      valid: false,
      mimeType: normalizeImageMimeType(claimedMimeType),
      base64Data: "",
      reason: "Image payload contains invalid base64 characters.",
    };
  }

  const bytes = Buffer.from(cleaned, "base64");
  if (bytes.length < 16) {
    return {
      valid: false,
      mimeType: normalizeImageMimeType(claimedMimeType),
      base64Data: "",
      reason: "Decoded image payload is too small.",
    };
  }

  const isPng =
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isWebp =
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;

  if (!isPng && !isJpeg && !isWebp) {
    return {
      valid: false,
      mimeType: normalizeImageMimeType(claimedMimeType),
      base64Data: "",
      reason: "Image payload header does not match PNG, JPEG, or WebP.",
    };
  }

  const detectedMime = isPng ? "image/png" : isJpeg ? "image/jpeg" : "image/webp";
  return {
    valid: true,
    mimeType: detectedMime,
    base64Data: cleaned,
  };
}

async function listRawModelsFromClient(
  client: ServerGenAIClientLike,
  signal?: AbortSignal
): Promise<Array<{ name?: string; supportedActions?: string[] }>> {
  const res = await client.models.list({
    config: { pageSize: 100, queryBase: true, abortSignal: signal },
  });
  const items: Array<{ name?: string; supportedActions?: string[] }> = [];
  if (Array.isArray(res)) {
    for (const m of res) {
      items.push({ name: m.name, supportedActions: m.supportedActions });
    }
  } else if (res && Symbol.asyncIterator in res) {
    for await (const m of res as AsyncIterable<{
      name?: string;
      supportedActions?: string[];
    }>) {
      items.push({ name: m.name, supportedActions: m.supportedActions });
    }
  } else if (
    res &&
    typeof res === "object" &&
    "models" in res &&
    Array.isArray(res.models)
  ) {
    for (const m of res.models) {
      items.push({ name: m.name, supportedActions: m.supportedActions });
    }
  }
  return items;
}

function extractImageFromInteraction(interaction: Record<string, unknown>): {
  interactionId?: string;
  imageBase64: string;
  mimeType: string;
  captionText: string;
} {
  const interactionId =
    typeof interaction.id === "string" ? interaction.id : undefined;
  let imageBase64 = "";
  let mimeType = "image/png";
  const textParts: string[] = [];

  const outputImage = interaction.output_image as
    | { data?: string; mime_type?: string }
    | undefined;
  if (outputImage?.data && typeof outputImage.data === "string") {
    imageBase64 = outputImage.data;
    mimeType = outputImage.mime_type || "image/png";
  }

  if (
    typeof interaction.output_text === "string" &&
    interaction.output_text.trim()
  ) {
    textParts.push(interaction.output_text.trim());
  }

  const steps = Array.isArray(interaction.steps)
    ? (interaction.steps as Array<Record<string, unknown>>)
    : [];
  for (const step of steps) {
    if (step?.type === "model_output" || !step?.type) {
      const contents = Array.isArray(step?.content)
        ? (step.content as Array<Record<string, unknown>>)
        : [];
      for (const c of contents) {
        if (c?.type === "image" && typeof c.data === "string" && !imageBase64) {
          imageBase64 = c.data;
          if (typeof c.mime_type === "string" && c.mime_type) {
            mimeType = c.mime_type;
          }
        } else if (
          c?.type === "text" &&
          typeof c.text === "string" &&
          c.text.trim()
        ) {
          textParts.push(c.text.trim());
        }
      }
    }
  }

  const outputs = Array.isArray(interaction.outputs)
    ? (interaction.outputs as Array<Record<string, unknown>>)
    : [];
  for (const out of outputs) {
    if (out?.type === "image" && typeof out.data === "string" && !imageBase64) {
      imageBase64 = out.data;
      if (typeof out.mime_type === "string" && out.mime_type) {
        mimeType = out.mime_type;
      }
    } else if (
      out?.type === "text" &&
      typeof out.text === "string" &&
      out.text.trim()
    ) {
      textParts.push(out.text.trim());
    }
  }

  return {
    interactionId,
    imageBase64,
    mimeType,
    captionText: Array.from(new Set(textParts)).join("\n"),
  };
}

export function getServerImageStatus(): {
  configured: boolean;
  discoveredImageModels: string[];
  generationTestedAtMs: number | null;
} {
  return {
    configured: isServerGeminiConfigured() || Boolean(customServerImageClientFactory),
    discoveredImageModels: cachedDiscoveredModels,
    generationTestedAtMs: cachedGenerationTestedAtMs,
  };
}

export async function testServerImageAvailability(signal?: AbortSignal): Promise<{
  ok: boolean;
  latencyMs: number;
  validationStatus: ImageSlotValidationStatus;
  discoveredModels: string[];
  message: string;
}> {
  if (!isServerGeminiConfigured() && !customServerImageClientFactory) {
    return {
      ok: false,
      latencyMs: 0,
      validationStatus: "missing_key",
      discoveredModels: [],
      message:
        "Server GEMINI_API_KEY is not configured yet. Set it in Settings > Secrets.",
    };
  }

  const start = Date.now();
  try {
    const client = getClient();
    const items = await listRawModelsFromClient(client, signal);
    const discovered = discoverImageModelsFromList(items).map((m) => m.id);
    cachedDiscoveredModels = discovered;

    const validationStatus: ImageSlotValidationStatus =
      discovered.length > 0 ? "image_model_available" : "key_authenticated";

    return {
      ok: true,
      latencyMs: Date.now() - start,
      validationStatus,
      discoveredModels: discovered,
      message:
        discovered.length > 0
          ? `Server Gemini Image models available (${discovered[0]}).`
          : "Server Gemini API key authenticated, though no dedicated image model appeared in model discovery.",
    };
  } catch (err) {
    const classified = classifyImageApiError(err, "Google Gemini Image");
    const validationStatus: ImageSlotValidationStatus =
      classified.category === "billing_required"
        ? "billing_required"
        : classified.category === "auth_error" ||
            classified.category === "permission_denied"
          ? "auth_error"
          : classified.category === "quota_exhausted"
            ? "quota_exhausted"
            : "temporarily_unavailable";

    return {
      ok: false,
      latencyMs: Date.now() - start,
      validationStatus,
      discoveredModels: [],
      message: classified.message,
    };
  }
}

export async function runPaidServerImageTest(signal?: AbortSignal): Promise<{
  ok: boolean;
  latencyMs: number;
  modelId?: string;
  message: string;
}> {
  if (!isServerGeminiConfigured() && !customServerImageClientFactory) {
    return {
      ok: false,
      latencyMs: 0,
      message:
        "Server GEMINI_API_KEY is not configured yet. Set it in Settings > Secrets.",
    };
  }

  const start = Date.now();
  try {
    const client = getClient();
    const items = await listRawModelsFromClient(client, signal);
    const discovered = discoverImageModelsFromList(items);
    const candidates = selectImageModelOrder({
      discoveredModels: discovered,
      mode: "generate",
      referenceCount: 0,
      rejectedModels: rejectedServerModels,
    });

    const targetModel = candidates[0] || DEFAULT_LIGHTWEIGHT_IMAGE_MODEL;
    const interaction = await client.interactions.create(
      {
        model: targetModel,
        input: "Minimal geometric cyan circle icon on a dark navy background.",
        response_modalities: ["image", "text"],
        store: false,
        generation_config: {
          image_config: {
            aspect_ratio: "1:1",
          },
        },
      },
      {
        timeout_ms: 60000,
        fetch_options: signal ? { signal } : undefined,
      }
    );

    const parsed = extractImageFromInteraction(interaction);
    if (!parsed.imageBase64) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: "Server Gemini Image responded without image bytes during test.",
      };
    }

    const integrity = validateServerBase64ImageIntegrity(
      parsed.imageBase64,
      parsed.mimeType
    );
    if (!integrity.valid) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: `Server returned invalid image data: ${integrity.reason}`,
      };
    }

    cachedGenerationTestedAtMs = Date.now();
    cachedDiscoveredModels = Array.from(
      new Set([targetModel, ...discovered.map((d) => d.id)])
    );

    return {
      ok: true,
      latencyMs: Date.now() - start,
      modelId: targetModel,
      message: `Server Gemini Image passed live generation test with ${targetModel}.`,
    };
  } catch (err) {
    const classified = classifyImageApiError(err, "Google Gemini Image");
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: classified.message,
    };
  }
}

export interface ServerImageGenInput {
  prompt: string;
  attachments?: Array<{ mimeType: string; base64Data: string }>;
  mode?: "generate" | "edit" | "variation";
  aspectRatio?: ImageAspectRatio;
  preferredModelId?: string;
  quality?: ImageQualityTier;
  previousInteractionId?: string;
  fallbackImage?: { mimeType: string; base64Data: string };
  signal?: AbortSignal;
}

export interface ServerImageGenOutput {
  dataUrl: string;
  mimeType: string;
  caption: string;
  modelId: string;
  interactionId?: string;
  mode: "generate" | "edit" | "variation";
  aspectRatio: ImageAspectRatio;
}

export async function executeServerImageGeneration(
  params: ServerImageGenInput
): Promise<ServerImageGenOutput> {
  const {
    prompt,
    attachments = [],
    aspectRatio = "1:1",
    preferredModelId,
    quality = "balanced",
    previousInteractionId,
    fallbackImage,
    signal,
  } = params;

  const client = getClient();
  const mode: "generate" | "edit" | "variation" =
    params.mode ||
    (attachments.length > 0 || previousInteractionId || fallbackImage
      ? "edit"
      : "generate");

  let discovered: Array<{ id: string; tier: "lightweight" | "capable" }> = [];
  try {
    const items = await listRawModelsFromClient(client, signal);
    discovered = discoverImageModelsFromList(items);
    if (discovered.length > 0) {
      cachedDiscoveredModels = discovered.map((d) => d.id);
    }
  } catch (listErr) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const classified = classifyImageApiError(listErr, "Google Gemini Image");
    if (
      classified.category === "auth_error" ||
      classified.category === "billing_required" ||
      classified.category === "permission_denied"
    ) {
      throw new ServerGeminiError(classified.message, {
        errorType: "auth",
        statusCode:
          classified.statusCode ||
          (classified.category === "auth_error" ? 401 : 403),
      });
    }
    discovered = cachedDiscoveredModels.map((id) => ({
      id,
      tier:
        id.toLowerCase().includes("pro") ||
        id.toLowerCase().includes("nano-banana")
          ? ("capable" as const)
          : ("lightweight" as const),
    }));
  }

  const modelOrder = selectImageModelOrder({
    discoveredModels: discovered,
    mode,
    referenceCount: attachments.length,
    rejectedModels: rejectedServerModels,
    preferredModelId,
  });

  const buildInputPayload = (
    overrideImage?: { base64Data: string; mimeType: string }
  ): string | Array<Record<string, unknown>> => {
    const contentItems: Array<Record<string, unknown>> = [];
    for (const att of attachments) {
      if (att.base64Data) {
        contentItems.push({
          type: "image",
          data: att.base64Data,
          mime_type: normalizeImageMimeType(att.mimeType),
        });
      }
    }
    if (contentItems.length === 0 && overrideImage?.base64Data) {
      contentItems.push({
        type: "image",
        data: overrideImage.base64Data,
        mime_type: normalizeImageMimeType(overrideImage.mimeType),
      });
    }
    const cleanPrompt = prompt.slice(0, 2000).trim();
    if (contentItems.length === 0) {
      return cleanPrompt;
    }
    contentItems.push({ type: "text", text: cleanPrompt });
    return contentItems;
  };

  let lastError: ClassifiedImageError | null = null;

  for (let mIdx = 0; mIdx < Math.min(modelOrder.length, 3); mIdx += 1) {
    const modelId = modelOrder[mIdx];

    const runInteraction = async (opts?: {
      usePreviousInteractionId?: string;
      overrideImage?: { base64Data: string; mimeType: string };
    }): Promise<Record<string, unknown>> => {
      const supportsHighRes =
        modelId.toLowerCase().includes("pro-image") ||
        modelId.toLowerCase().includes("nano-banana") ||
        modelId.toLowerCase().includes("3.1-flash-image");
      const targetImageSize =
        supportsHighRes && quality === "high" ? "2K" : "1K";
      const reqBody: Record<string, unknown> = {
        model: modelId,
        input: buildInputPayload(opts?.overrideImage),
        response_modalities: ["image", "text"],
        store: true,
        generation_config: {
          image_config: {
            aspect_ratio: aspectRatio,
            ...(supportsHighRes ? { image_size: targetImageSize } : {}),
          },
        },
      };
      if (opts?.usePreviousInteractionId && !opts?.overrideImage) {
        reqBody.previous_interaction_id = opts.usePreviousInteractionId;
      }
      return await client.interactions.create(reqBody, {
        timeout_ms: 60000,
        fetch_options: signal ? { signal } : undefined,
      });
    };

    try {
      let interaction: Record<string, unknown>;
      try {
        if (
          mode === "edit" &&
          attachments.length === 0 &&
          previousInteractionId
        ) {
          interaction = await runInteraction({
            usePreviousInteractionId: previousInteractionId,
          });
        } else if (
          mode === "edit" &&
          attachments.length === 0 &&
          fallbackImage?.base64Data
        ) {
          interaction = await runInteraction({
            overrideImage: fallbackImage,
          });
        } else {
          interaction = await runInteraction();
        }
      } catch (firstErr) {
        const classifiedFirst = classifyImageApiError(
          firstErr,
          "Google Gemini Image"
        );
        if (
          classifiedFirst.category === "interaction_expired" &&
          fallbackImage?.base64Data
        ) {
          interaction = await runInteraction({
            overrideImage: fallbackImage,
          });
        } else {
          throw firstErr;
        }
      }

      const extracted = extractImageFromInteraction(interaction);
      if (!extracted.imageBase64) {
        throw new Error(
          `Google Gemini Image completed without returning image bytes.${
            extracted.captionText ? ` ${extracted.captionText}` : ""
          }`
        );
      }

      const integrity = validateServerBase64ImageIntegrity(
        extracted.imageBase64,
        extracted.mimeType
      );
      if (!integrity.valid) {
        throw new Error(
          `Google Gemini Image returned corrupt or unsupported image data: ${integrity.reason}`
        );
      }

      const actionVerb =
        mode === "edit"
          ? "Edited"
          : mode === "variation"
            ? "Created variation"
            : "Generated";

      return {
        dataUrl: `data:${integrity.mimeType};base64,${integrity.base64Data}`,
        mimeType: integrity.mimeType,
        caption:
          extracted.captionText ||
          `${actionVerb} with Google Gemini Image (${modelId}).`,
        modelId,
        interactionId: extracted.interactionId,
        mode,
        aspectRatio,
      };
    } catch (genErr) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const classified = classifyImageApiError(genErr, "Google Gemini Image");
      lastError = classified;

      if (classified.retryableModelFallback && mIdx < modelOrder.length - 1) {
        rejectedServerModels.add(modelId);
        continue;
      }
      const mappedErrorType =
        classified.category === "quota_exhausted"
          ? "quota"
          : classified.category === "auth_error" ||
              classified.category === "billing_required" ||
              classified.category === "permission_denied"
            ? "auth"
            : classified.category === "model_unavailable"
              ? "model"
              : classified.category === "network" ||
                  classified.category === "timeout"
                ? "network"
                : classified.category === "safety_rejection" ||
                    classified.category === "unsupported_request"
                  ? "unsupported"
                  : "other";
      const mappedStatusCode =
        classified.statusCode ||
        (classified.category === "safety_rejection" ||
        classified.category === "unsupported_request"
          ? 400
          : classified.category === "billing_required" ||
              classified.category === "permission_denied"
            ? 403
            : 500);
      throw new ServerGeminiError(classified.message, {
        errorType: mappedErrorType,
        statusCode: mappedStatusCode,
      });
    }
  }

  throw new Error(
    lastError?.message ||
      "Unable to generate image using server-side Google Gemini Image models."
  );
}
