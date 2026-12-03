import type { ProviderId, RequestCapability } from "../../types/jarvis";
import type { RequestClassification } from "./types";

export interface ProviderCapabilitySupport {
  text_chat: boolean;
  vision: boolean;
  textDocumentAnalysis: boolean;
  binaryPdfAnalysis: boolean;
  image_generation: boolean;
}

export const PROVIDER_CAPABILITY_MATRIX: Record<
  ProviderId,
  ProviderCapabilitySupport
> = {
  gemini: {
    text_chat: true,
    vision: true,
    textDocumentAnalysis: true,
    binaryPdfAnalysis: true,
    image_generation: true,
  },
  openai: {
    text_chat: true,
    vision: true,
    textDocumentAnalysis: true,
    binaryPdfAnalysis: false,
    image_generation: false,
  },
  groq: {
    text_chat: true,
    vision: true, // Requires discovered vision/Llama-4 model; checked dynamically at model selection
    textDocumentAnalysis: true,
    binaryPdfAnalysis: false,
    image_generation: false,
  },
};

export function isProviderCapable(
  providerId: ProviderId,
  classification: RequestClassification
): boolean {
  const cap = PROVIDER_CAPABILITY_MATRIX[providerId];
  switch (classification.requiredCapability) {
    case "image_generation":
      return cap.image_generation;
    case "vision":
      return cap.vision;
    case "document_analysis":
      return classification.hasBinaryPdf
        ? cap.binaryPdfAnalysis
        : cap.textDocumentAnalysis;
    case "text_chat":
    default:
      return cap.text_chat;
  }
}

export function getCompatibleFallbackProviders(
  primaryProviderId: ProviderId,
  classification: RequestClassification
): ProviderId[] {
  const order: ProviderId[] = ["gemini", "openai", "groq"];
  return order.filter(
    (id) => id !== primaryProviderId && isProviderCapable(id, classification)
  );
}

export function describeCapabilityLabel(cap: RequestCapability): string {
  switch (cap) {
    case "reasoning":
      return "Deep Reasoning";
    case "vision":
      return "Vision Analysis";
    case "image_generation":
      return "Image Intelligence";
    case "document_analysis":
      return "Document Analysis";
    case "tts":
      return "Voice Speech";
    case "stt":
      return "Voice Input (STT)";
    case "video":
      return "Video Understanding";
    case "embeddings":
      return "Embeddings";
    case "text_chat":
    default:
      return "Chat";
  }
}
