import type {
  ImageAspectRatio,
  ImageModelSpec,
  ImageProviderId,
  ImageQualityTier,
} from "../../types/jarvis";

const STANDARD_RATIOS: ImageAspectRatio[] = ["1:1", "4:3", "3:4", "16:9", "9:16"];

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
    pricingNote: "Google Gemini Image (server-managed / Google Cloud billing)",
    authRequirement: "Server GEMINI_API_KEY",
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
    authRequirement: "Server GEMINI_API_KEY",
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
    authRequirement: "Server GEMINI_API_KEY",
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
    authRequirement: "Server GEMINI_API_KEY",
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
    authRequirement: "Server GEMINI_API_KEY",
  },
];

export const CLOUDFLARE_IMAGE_MODELS: ImageModelSpec[] = [
  {
    id: "@cf/black-forest-labs/flux-1-schnell",
    providerId: "cloudflare",
    displayName: "FLUX.1 Schnell (Black Forest Labs)",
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

export const ALL_CURATED_IMAGE_MODELS: ImageModelSpec[] = [
  ...GEMINI_IMAGE_MODELS,
  ...CLOUDFLARE_IMAGE_MODELS,
];

export function getImageModelsForProvider(
  providerId: ImageProviderId
): ImageModelSpec[] {
  return providerId === "cloudflare"
    ? CLOUDFLARE_IMAGE_MODELS
    : GEMINI_IMAGE_MODELS;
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
  return providerId === "cloudflare"
    ? CLOUDFLARE_IMAGE_MODELS[0].id
    : GEMINI_IMAGE_MODELS[0].id;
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
