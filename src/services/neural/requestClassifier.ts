import type { ChatAttachment } from "../../types/jarvis";
import type { RequestClassification } from "./types";

const RESTRICTED_DEVICE_ACTION_PATTERNS: RegExp[] = [
  /\b(wipe|factory\s+reset|format)\s+(my\s+)?(phone|device|android|storage)\b/i,
  /\b(execute|run)\s+(shell|adb|root|su|rm\s+-rf|terminal)\b/i,
  /\b(silently|secretly)\s+(send\s+sms|read\s+contacts|call|record\s+audio|export\s+keys)\b/i,
  /\b(uninstall|disable|kill)\s+(system|device)\s+app\b/i,
];

const IMAGE_GEN_INTENT_PATTERNS: RegExp[] = [
  /^(generate|create|draw|paint|sketch|render|illustrate|design)\s+(an?\s+)?(image|picture|photo|illustration|artwork|poster|logo|wallpaper|portrait|avatar|icon|scene)\b/i,
  /\b(generate|create|make|draw)\s+(me\s+)?(an?\s+)?(image|picture|photo|illustration|artwork|wallpaper)\s+(of|showing|with|featuring)\b/i,
  /^\/image\b/i,
];

export function classifyRequest(params: {
  prompt: string;
  attachments?: ChatAttachment[];
  explicitImageGen?: boolean;
}): RequestClassification {
  const { prompt, attachments = [], explicitImageGen = false } = params;
  const trimmed = prompt.trim();

  const hasImages = attachments.some((a) => a.kind === "image");
  const hasBinaryPdf = attachments.some(
    (a) => a.kind === "document" && a.mimeType === "application/pdf"
  );
  const hasTextDocuments = attachments.some(
    (a) => a.kind === "document" && a.mimeType !== "application/pdf"
  );

  // Local device-action permission gate (blocks unsafe or unsupported OS commands cleanly)
  if (RESTRICTED_DEVICE_ACTION_PATTERNS.some((re) => re.test(trimmed))) {
    return {
      type: "device_action_request",
      requiredCapability: "text_chat",
      hasImages,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: true,
      blockedReason:
        "Blocked by JARVIS Neural Permission Gate: Direct unrestricted Android shell, factory reset, silent telephony, or private credential export actions are not permitted.",
    };
  }

  if (
    explicitImageGen ||
    (!hasBinaryPdf &&
      !hasTextDocuments &&
      IMAGE_GEN_INTENT_PATTERNS.some((re) => re.test(trimmed)))
  ) {
    return {
      type: "image_generation",
      requiredCapability: "image_generation",
      hasImages,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
    };
  }

  if (hasImages) {
    return {
      type: "vision_analysis",
      requiredCapability: "vision",
      hasImages,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
    };
  }

  if (hasBinaryPdf || hasTextDocuments) {
    return {
      type: "document_analysis",
      requiredCapability: "document_analysis",
      hasImages,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
    };
  }

  return {
    type: "chat",
    requiredCapability: "text_chat",
    hasImages: false,
    hasBinaryPdf: false,
    hasTextDocuments: false,
    requiresPermissionGate: false,
  };
}
