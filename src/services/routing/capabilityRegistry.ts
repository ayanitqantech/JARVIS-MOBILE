import type {
  ApiProtocolId,
  BuiltInProviderId,
  UniversalModelRecord,
} from "../../types/jarvis";

/**
 * Centralized 11-capability taxonomy for JARVIS Mobile.
 * Unknown capabilities always evaluate to unsupported ("unknown" -> false)
 * until verified from provider metadata or official endpoint responses.
 */
export type CentralCapabilityKey =
  | "chat"
  | "reasoning"
  | "vision"
  | "image_understanding"
  | "image_generation"
  | "image_editing"
  | "document_analysis"
  | "stt"
  | "tts"
  | "realtime_voice"
  | "embeddings";

export interface CapabilityDefinition {
  key: CentralCapabilityKey;
  label: string;
  description: string;
  textPipeline: boolean;
  requiresExplicitVerification: boolean;
}

export const CENTRAL_CAPABILITY_REGISTRY: Record<
  CentralCapabilityKey,
  CapabilityDefinition
> = {
  chat: {
    key: "chat",
    label: "General Chat",
    description: "Text conversation and assistant replies",
    textPipeline: true,
    requiresExplicitVerification: false,
  },
  reasoning: {
    key: "reasoning",
    label: "Advanced Reasoning",
    description: "Multi-step reasoning, analysis, and problem solving",
    textPipeline: true,
    requiresExplicitVerification: true,
  },
  vision: {
    key: "vision",
    label: "Vision",
    description: "Visual input processing for photos and screenshots",
    textPipeline: true,
    requiresExplicitVerification: true,
  },
  image_understanding: {
    key: "image_understanding",
    label: "Image Understanding",
    description: "Visual question answering, OCR, and scene analysis",
    textPipeline: true,
    requiresExplicitVerification: true,
  },
  image_generation: {
    key: "image_generation",
    label: "Image Generation",
    description: "Text-to-image generation",
    textPipeline: false,
    requiresExplicitVerification: true,
  },
  image_editing: {
    key: "image_editing",
    label: "Image Editing",
    description: "Reference-image modification, variation, or inpainting",
    textPipeline: false,
    requiresExplicitVerification: true,
  },
  document_analysis: {
    key: "document_analysis",
    label: "Document Analysis",
    description: "Native file or PDF comprehension",
    textPipeline: true,
    requiresExplicitVerification: true,
  },
  stt: {
    key: "stt",
    label: "Speech-to-Text",
    description: "Audio transcription to text",
    textPipeline: false,
    requiresExplicitVerification: true,
  },
  tts: {
    key: "tts",
    label: "Text-to-Speech",
    description: "Speech synthesis from text",
    textPipeline: false,
    requiresExplicitVerification: true,
  },
  realtime_voice: {
    key: "realtime_voice",
    label: "Realtime Voice",
    description: "Low-latency bidirectional voice sessions",
    textPipeline: false,
    requiresExplicitVerification: true,
  },
  embeddings: {
    key: "embeddings",
    label: "Embeddings",
    description: "Dense vector embeddings for semantic search",
    textPipeline: false,
    requiresExplicitVerification: true,
  },
};

export const ALL_CENTRAL_CAPABILITIES: CentralCapabilityKey[] = [
  "chat",
  "reasoning",
  "vision",
  "image_understanding",
  "image_generation",
  "image_editing",
  "document_analysis",
  "stt",
  "tts",
  "realtime_voice",
  "embeddings",
];

export type CapabilityVerificationStatus = "verified" | "unknown";

export type ModelCapabilityMatrix = Record<
  CentralCapabilityKey,
  CapabilityVerificationStatus
>;

/**
 * Evaluates a model's 11-capability matrix strictly from its discovered flags.
 * Missing/false/undefined flags remain "unknown" (never assumed supported).
 */
export function getModelCapabilityMatrix(
  model: UniversalModelRecord
): ModelCapabilityMatrix {
  const c = model.capabilities || ({} as Partial<UniversalModelRecord["capabilities"]>);
  const isAvailable = model.isAvailable !== false;
  const flag = (val: boolean | undefined): CapabilityVerificationStatus =>
    isAvailable && val === true ? "verified" : "unknown";

  return {
    chat: flag(c.chat),
    reasoning: flag(c.reasoning),
    vision: flag(c.vision),
    image_understanding: flag(c.image_understanding ?? c.vision),
    image_generation: flag(c.image_generation),
    image_editing: flag(c.image_editing),
    document_analysis: flag(c.document_analysis),
    stt: flag(c.stt),
    tts: flag(c.tts),
    realtime_voice: flag(c.realtime_voice),
    embeddings: flag(c.embeddings),
  };
}

export function isCapabilityVerifiedForModel(
  model: UniversalModelRecord,
  capability: CentralCapabilityKey
): boolean {
  return getModelCapabilityMatrix(model)[capability] === "verified";
}

export interface ProviderDiscoveryStrategy {
  providerType: BuiltInProviderId;
  protocol: ApiProtocolId;
  supportsOfficialDiscovery: boolean;
  discoveryEndpointDescription: string;
  fallbackStrategy: string;
}

/**
 * Explicit discovery strategy per provider and gateway.
 * Providers without an official catalog endpoint never fabricate model IDs.
 */
export function getProviderDiscoveryStrategy(
  providerType: BuiltInProviderId,
  protocol: ApiProtocolId
): ProviderDiscoveryStrategy {
  if (protocol === "gemini_direct" || protocol === "gemini_server") {
    return {
      providerType,
      protocol,
      supportsOfficialDiscovery: true,
      discoveryEndpointDescription: "GET /v1beta/models (x-goog-api-key)",
      fallbackStrategy:
        "Preserve last valid cached catalog on transient failure; require user refresh or alternate provider if empty.",
    };
  }
  if (protocol === "openrouter") {
    return {
      providerType,
      protocol,
      supportsOfficialDiscovery: true,
      discoveryEndpointDescription: "GET /api/v1/models + GET /api/v1/images/models",
      fallbackStrategy:
        "Preserve last valid cached catalog on failure; filter strictly by verified architecture/modalities and pricing.",
    };
  }
  if (protocol === "anthropic_messages") {
    return {
      providerType,
      protocol,
      supportsOfficialDiscovery: true,
      discoveryEndpointDescription: "GET /v1/models (x-api-key + anthropic-version)",
      fallbackStrategy:
        "Preserve last valid cached catalog on failure; never substitute hardcoded model IDs.",
    };
  }
  if (protocol === "cloudflare_workers_ai") {
    return {
      providerType,
      protocol,
      supportsOfficialDiscovery: true,
      discoveryEndpointDescription:
        "GET /client/v4/accounts/{accountId}/ai/models/search",
      fallbackStrategy:
        "Requires Account ID + API token for live search. Without credentials, only cached entries are used; no fabricated IDs.",
    };
  }
  if (protocol === "elevenlabs_tts") {
    return {
      providerType,
      protocol,
      supportsOfficialDiscovery: true,
      discoveryEndpointDescription: "GET /v1/voices (xi-api-key)",
      fallbackStrategy:
        "Preserve last valid cached voice list on failure; require manual voice ID only if discovery is unavailable.",
    };
  }
  if (protocol === "pollinations") {
    return {
      providerType,
      protocol,
      supportsOfficialDiscovery: true,
      discoveryEndpointDescription: "Pollinations /models image catalog endpoint",
      fallbackStrategy:
        "Preserve last valid cached catalog on failure; do not assume unverified modalities.",
    };
  }
  if (protocol === "custom_http") {
    return {
      providerType,
      protocol,
      supportsOfficialDiscovery: false,
      discoveryEndpointDescription:
        "Optional user-configured modelsEndpointUrl (GET JSON array/data/models)",
      fallbackStrategy:
        "Custom HTTP endpoints do not share a universal discovery spec. Uses configured modelsEndpointUrl when supplied, or requires user-entered model ID.",
    };
  }
  // OpenAI, Groq, DeepSeek, xAI, Kilo Gateway, OmniRoute, Mistral, Together, Fireworks, Hugging Face Router, Custom OpenAI-Compatible
  return {
    providerType,
    protocol,
    supportsOfficialDiscovery: true,
    discoveryEndpointDescription: "GET {baseUrl}/models (Bearer API key)",
    fallbackStrategy:
      "If endpoint returns 404/405 (no /models route), preserve last valid cached catalog or require explicit user-specified model ID without fabricating IDs.",
  };
}
