import type {
  ImageAspectRatio,
  ImageModelSpec,
  ImageProviderId,
  ImageQualityTier,
  UniversalModelRecord,
} from "../../types/jarvis";

const STANDARD_RATIOS: ImageAspectRatio[] = ["1:1", "4:3", "3:4", "16:9", "9:16"];

export const CLOUDFLARE_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "@cf/black-forest-labs/flux-1-schnell",
    providerId: "cloudflare",
    displayName: "FLUX.1 Schnell (Verified Free Tier)",
    tier: "lightweight",
    recommended: true,
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: ["1:1"],
    supportedQualities: ["fast", "balanced", "high"],
    pricingNote: "Cloudflare Workers AI · 10,000 free Neurons/day (resets 00:00 UTC)",
    authRequirement: "Server proxy or BYOK Cloudflare Account ID + API Token",
  },
  {
    id: "@cf/black-forest-labs/flux-2-dev",
    providerId: "cloudflare",
    displayName: "FLUX.2 Dev (Text + Reference Edit)",
    tier: "capable",
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced", "high"],
    pricingNote: "Cloudflare Workers AI · 10,000 free Neurons/day (higher Neuron cost)",
    authRequirement: "Server proxy or BYOK Cloudflare Account ID + API Token",
  },
  {
    id: "@cf/stabilityai/stable-diffusion-xl-base-1.0",
    providerId: "cloudflare",
    displayName: "Stable Diffusion XL 1.0 Base",
    tier: "capable",
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced", "high"],
    pricingNote: "Cloudflare Workers AI · 10,000 free Neurons/day",
    authRequirement: "Server proxy or BYOK Cloudflare Account ID + API Token",
  },
  {
    id: "@cf/bytedance/stable-diffusion-xl-lightning",
    providerId: "cloudflare",
    displayName: "SDXL Lightning (ByteDance Fast)",
    tier: "lightweight",
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced"],
    pricingNote: "Cloudflare Workers AI · Ultra-fast free-tier Neurons",
    authRequirement: "Server proxy or BYOK Cloudflare Account ID + API Token",
  },
];

export const GEMINI_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "gemini-3.1-flash-lite-image",
    providerId: "google_gemini",
    displayName: "Nano Banana Flash Lite (3.1)",
    tier: "lightweight",
    recommended: true,
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: true,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced"],
    pricingNote: "Google Gemini Image (Direct BYOK / Google AI Studio billing)",
    authRequirement: "Google Gemini API key (BYOK)",
  },
  {
    id: "gemini-3.1-flash-image",
    providerId: "google_gemini",
    displayName: "Nano Banana Flash (3.1)",
    tier: "lightweight",
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: true,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced", "high"],
    pricingNote: "Google Gemini Image workhorse (multi-reference consistency)",
    authRequirement: "Google Gemini API key (BYOK)",
  },
  {
    id: "gemini-nano-banana-2.1",
    providerId: "google_gemini",
    displayName: "Nano Banana 2.1",
    tier: "capable",
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: true,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["balanced", "high"],
    pricingNote: "High-fidelity multi-turn Nano Banana generation & editing",
    authRequirement: "Google Gemini API key (BYOK)",
  },
  {
    id: "gemini-3-pro-image",
    providerId: "google_gemini",
    displayName: "Gemini 3 Pro Image (Nano Banana Pro)",
    tier: "capable",
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: true,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["balanced", "high"],
    pricingNote: "Pro reasoning + crisp rendered typography (higher cost)",
    authRequirement: "Google Gemini API key (BYOK)",
  },
  {
    id: "gemini-2.5-flash-image",
    providerId: "google_gemini",
    displayName: "Nano Banana Legacy (2.5 Flash)",
    tier: "lightweight",
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: true,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced"],
    pricingNote: "Legacy Gemini 2.5 Flash Image compatibility model",
    authRequirement: "Google Gemini API key (BYOK)",
  },
];

export const OPENROUTER_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "google/gemini-3.1-flash-lite-image",
    providerId: "openrouter",
    displayName: "Gemini 3.1 Flash Lite Image (OpenRouter)",
    tier: "lightweight",
    recommended: true,
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced", "high"],
    pricingNote: "Paid OpenRouter credits (multimodal image output)",
    authRequirement: "OpenRouter API key",
  },
  {
    id: "black-forest-labs/flux.2-pro",
    providerId: "openrouter",
    displayName: "FLUX.2 Pro (OpenRouter Images API)",
    tier: "capable",
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["balanced", "high"],
    pricingNote: "Paid OpenRouter credits (/v1/images endpoint)",
    authRequirement: "OpenRouter API key",
  },
];

export const OPENAI_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "gpt-image-1",
    providerId: "openai",
    displayName: "GPT Image 1",
    tier: "capable",
    recommended: true,
    capabilities: {
      textToImage: true,
      imageToImage: true,
      imageEditing: true,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced", "high"],
    pricingNote: "Paid OpenAI API credits (supports n=1..4 & image editing)",
    authRequirement: "OpenAI API key",
  },
  {
    id: "dall-e-3",
    providerId: "openai",
    displayName: "DALL·E 3",
    tier: "capable",
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["balanced", "high"],
    pricingNote: "Paid OpenAI API credits",
    authRequirement: "OpenAI API key",
  },
];

export const TOGETHER_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "black-forest-labs/FLUX.1-schnell",
    providerId: "together",
    displayName: "FLUX.1 Schnell (Together)",
    tier: "lightweight",
    recommended: true,
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced"],
    pricingNote: "Paid Together AI credits",
    authRequirement: "Together API key",
  },
];

export const HUGGINGFACE_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "black-forest-labs/FLUX.1-schnell",
    providerId: "huggingface",
    displayName: "FLUX.1 Schnell (HF Router)",
    tier: "lightweight",
    recommended: true,
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced"],
    pricingNote: "HF PRO ($2/mo credit) or prepaid credits ($0 returns 402)",
    authRequirement: "Hugging Face token",
  },
];

export const POLLINATIONS_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "flux",
    providerId: "pollinations",
    displayName: "Flux (Pollinations)",
    tier: "lightweight",
    recommended: true,
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced"],
    pricingNote: "Pollen API key from enter.pollinations.ai",
    authRequirement: "Pollinations API key",
  },
  {
    id: "zimage",
    providerId: "pollinations",
    displayName: "Z-Image Turbo (Pollinations)",
    tier: "lightweight",
    capabilities: {
      textToImage: true,
      imageToImage: false,
      imageEditing: false,
      multiTurnSession: false,
    },
    supportedAspectRatios: STANDARD_RATIOS,
    supportedQualities: ["fast", "balanced"],
    pricingNote: "Pollen API key from enter.pollinations.ai",
    authRequirement: "Pollinations API key",
  },
];

export const ALL_CURATED_IMAGE_MODELS: ImageModelSpec[] = [
  ...CLOUDFLARE_IMAGE_MODELS,
  ...GEMINI_IMAGE_MODELS,
  ...OPENROUTER_IMAGE_MODELS,
  ...OPENAI_IMAGE_MODELS,
  ...TOGETHER_IMAGE_MODELS,
  ...HUGGINGFACE_IMAGE_MODELS,
  ...POLLINATIONS_IMAGE_MODELS,
];

export function getImageModelsForProvider(
  providerId: ImageProviderId,
  discoveredModels?: UniversalModelRecord[]
): ImageModelSpec[] {
  const curatedMap = new Map<ImageProviderId, ImageModelSpec[]>([
    ["cloudflare", CLOUDFLARE_IMAGE_MODELS],
    ["google_gemini", GEMINI_IMAGE_MODELS],
    ["openrouter", OPENROUTER_IMAGE_MODELS],
    ["openai", OPENAI_IMAGE_MODELS],
    ["together", TOGETHER_IMAGE_MODELS],
    ["huggingface", HUGGINGFACE_IMAGE_MODELS],
    ["pollinations", POLLINATIONS_IMAGE_MODELS],
  ]);
  const base = [...(curatedMap.get(providerId) || [])];
  if (!discoveredModels || discoveredModels.length === 0) return base;

  const seen = new Set(base.map((m) => m.id.toLowerCase()));
  for (const m of discoveredModels) {
    if (!m.capabilities.image_generation) continue;
    if (seen.has(m.id.toLowerCase())) continue;
    seen.add(m.id.toLowerCase());
    base.push({
      id: m.id,
      providerId,
      displayName: m.displayName || m.id,
      tier: "capable",
      capabilities: {
        textToImage: true,
        imageToImage: Boolean(m.inputModalities?.includes("image")),
        imageEditing: Boolean(m.inputModalities?.includes("image")),
        multiTurnSession: providerId === "google_gemini",
      },
      supportedAspectRatios: STANDARD_RATIOS,
      supportedQualities: ["fast", "balanced", "high"],
      pricingNote: m.pricingSummary || "Discovered model",
      authRequirement: "Provider credentials",
    });
  }
  return base;
}

export function findImageModelSpec(modelId: string): ImageModelSpec | undefined {
  const normalized = modelId.trim().toLowerCase();
  return ALL_CURATED_IMAGE_MODELS.find(
    (m) => m.id.toLowerCase() === normalized
  );
}

export function getDefaultImageModelForProvider(
  providerId: ImageProviderId
): string {
  const list = getImageModelsForProvider(providerId);
  return list[0]?.id || CLOUDFLARE_IMAGE_MODELS[0].id;
}

export function supportsMultiImageOutput(
  providerId: ImageProviderId,
  modelId?: string
): boolean {
  if (providerId === "openai") {
    return !(modelId || "").toLowerCase().includes("dall-e-3");
  }
  return providerId === "together";
}

export function getImageProviderDisplayName(providerId: ImageProviderId | string): string {
  switch (providerId) {
    case "cloudflare":
      return "Cloudflare Workers AI";
    case "google_gemini":
      return "Google Gemini Image";
    case "openrouter":
      return "OpenRouter";
    case "openai":
      return "OpenAI Images";
    case "together":
      return "Together AI";
    case "fireworks":
      return "Fireworks AI";
    case "huggingface":
      return "Hugging Face";
    case "pollinations":
      return "Pollinations AI";
    case "custom_http":
      return "Custom HTTPS API";
    default:
      return String(providerId);
  }
}

export function isCloudflareModelId(modelId: string): boolean {
  const lower = modelId.trim().toLowerCase();
  return lower.startsWith("@cf/") || CLOUDFLARE_IMAGE_MODELS.some((m) => m.id === modelId);
}

export function resolveDimensionsForQualityAndRatio(
  aspectRatio: ImageAspectRatio,
  quality: ImageQualityTier,
  modelId: string
): {
  width: number;
  height: number;
  geminiImageSize: "1K" | "2K";
  steps: number;
} {
  const geminiImageSize: "1K" | "2K" = quality === "high" ? "2K" : "1K";
  const isSchnell = modelId.includes("flux-1-schnell");
  const isLightning = modelId.includes("sdxl-lightning");

  let steps = 20;
  if (isSchnell) {
    steps = quality === "fast" ? 4 : quality === "high" ? 8 : 6;
  } else if (isLightning) {
    steps = quality === "fast" ? 4 : quality === "high" ? 8 : 6;
  } else {
    steps = quality === "fast" ? 12 : quality === "high" ? 25 : 20;
  }

  const fastMap: Record<ImageAspectRatio, [number, number]> = {
    "1:1": [512, 512],
    "4:3": [640, 512],
    "3:4": [512, 640],
    "16:9": [768, 448],
    "9:16": [448, 768],
  };

  const standardMap: Record<ImageAspectRatio, [number, number]> = {
    "1:1": [1024, 1024],
    "4:3": [1024, 768],
    "3:4": [768, 1024],
    "16:9": [1024, 576],
    "9:16": [576, 1024],
  };

  const [width, height] =
    quality === "fast"
      ? fastMap[aspectRatio] || fastMap["1:1"]
      : standardMap[aspectRatio] || standardMap["1:1"];

  return { width, height, geminiImageSize, steps };
}
