import type { ChatAttachment } from "../../types/jarvis";
import type { RequestClassification } from "./types";

const RESTRICTED_DEVICE_ACTION_PATTERNS: RegExp[] = [
  /\b(wipe|factory\s+reset|format)\s+(my\s+)?(phone|device|android|storage)\b/i,
  /\b(execute|run)\s+(shell|adb|root|su|rm\s+-rf|terminal)\b/i,
  /\b(silently|secretly)\s+(send\s+sms|read\s+contacts|call|record\s+audio|export\s+keys)\b/i,
  /\b(uninstall|disable|kill)\s+(system|device)\s+app\b/i,
];

const TECHNICAL_IMAGE_EXCLUSIONS: RegExp[] = [
  /\b(docker|container|iso|disk|boot|firmware|vm|virtual\s+machine|kernel|ubuntu|linux|alpine)\s+image\b/i,
  /\b(how\s+(?:does|do)\s+(?:an?\s+)?images?\s+work|what\s+is\s+(?:a|an)\s+(?:docker|disk|iso|raster|vector)\s+image)\b/i,
  /\b(html|css|react|img\s+tag|svg\s+code|base64)\b.*\bimage\b/i,
];

const IMAGE_GEN_INTENT_PATTERNS: RegExp[] = [
  /^(generate|create|draw|paint|sketch|render|illustrate|design|make)\s+(me\s+)?(an?\s+)?([a-z0-9-]+\s+){0,3}(image|picture|photo|illustration|artwork|poster|logo|wallpaper|portrait|avatar|icon|scene)\b/i,
  /\b(generate|create|make|draw|paint|sketch|render|design)\s+(me\s+)?(an?\s+)?(image|picture|photo|illustration|artwork|poster|logo|wallpaper|portrait|avatar|icon)\s+(of|showing|with|featuring|for|about|in)\b/i,
  /^\/image\b/i,
  // Bengali image generation intents
  /(?:একটা|একটি|নতুন|সুন্দর)?\s*(?:ছবি|ইমেজ|পিকচার|লোগো|পোস্টার|ওয়ালপেপার|ওয়েলপেপার|আর্টওয়ার্ক|স্কেচ|কার্টুন\s+ছবি)\s*(?:তৈরি|তৈরী|বানাও|বানা|বানিয়ে|বানিয়ে|আঁকো|আঁক|এঁকে|জেনারেট)\s*(?:কর|করো|করে\s+দাও|দাও)?/u,
  /(?:তৈরি|তৈরী|বানাও|আঁকো|এঁকে\s+দাও|জেনারেট\s+করো)\s*(?:একটা|একটি)?\s*(?:ছবি|ইমেজ|পিকচার|লোগো|পোস্টার|ওয়ালপেপার|ওয়েলপেপার)/u,
];

const IMAGE_EDIT_INTENT_PATTERNS: RegExp[] = [
  /\b(edit|modify|restyle|retouch|remix|colorize|colourize|upscale|inpaint)\s+(this|the|my|that|attached|previous|last)?\s*(image|picture|photo|portrait|pic)?\b/i,
  /\b(change|replace|remove|erase|delete|swap|blur|brighten|darken)\s+(the\s+)?(background|sky|color|colour|clothes|shirt|outfit|hat|glasses|object|person|text|watermark|lighting)\b/i,
  /\b(add|put|place|insert)\s+.+\s+(in|into|on|onto|next\s+to|behind|around)\s+(the\s+)?(image|picture|photo|scene|background|it|this)\b/i,
  /\b(make|create|generate)\s+(a\s+|an\s+|more\s+)?(variation|variations|version|versions)\b/i,
  /\b(turn|convert|transform)\s+(this|it|the\s+image|the\s+photo|this\s+picture)\s+into\s+(a\s+|an\s+)?(cartoon|anime|sketch|painting|watercolor|oil\s+painting|3d|pixel\s+art|cyberpunk|portrait|illustration|line\s+art|vintage|night|sunset)\b/i,
  /\b(combine|merge|blend)\s+(these|both|the)\s+(two\s+|2\s+)?(images|pictures|photos)\b/i,
  // Bengali image editing & variation intents
  /(?:এই\s+|আগের\s+|ওই\s+)?(?:ছবিটা|ছবিটি|ছবির|ইমেজটা|ইমেজের)\s*(?:এডিট|পরিবর্তন|বদলাও|বদলে\s+দাও|রিস্টার্ট|ভ্যারিয়েশন|ভ্যারিয়েশন|রঙিন|কার্টুন|অ্যানিমে|স্কেচ)/u,
  /(?:ব্যাকগ্রাউন্ড|পটভূমি|আকাশ|রং|পোশাক|চশমা|টুপি)\s*(?:পরিবর্তন|বদলাও|বদলে\s+দাও|সরাও|সরিয়ে|সরিয়ে|মুছে)/u,
  /(?:ছবিতে|ছবিটাতে|ইমেজে)\s+.+\s*(?:যোগ\s+করো|বসাও|লাগাও|বদলিয়ে|বদলে)/u,
  /(?:দুটি|দুটো|এই)\s*(?:ছবি|ইমেজ)\s*(?:মিশিয়ে|মিশিয়ে|একসাথে|জুড়ে|জুড়ে)\s*(?:দাও|বানাও|তৈরি)/u,
];

const VISION_FOLLOWUP_PATTERNS: RegExp[] = [
  /\b(this|that|the|above|previous|last)\s+(image|photo|picture|screenshot|chart|graph|diagram|document|receipt|page)\b/i,
  /\b(in\s+the\s+(image|photo|picture|screenshot|chart|diagram)|what\s+color\s+(is|was)|what\s+else|read\s+the\s+text|ocr|transcribe)\b/i,
  /(?:ওই|আগের|এই|উপরের)\s*(?:ছবি|ছবিটা|ছবিতে|ছবিটাতে|ফটো|স্ক্রিনশট|চার্ট|ডায়াগ্রাম|ডায়াগ্রাম)/u,
  /(?:ছবিতে|ছবিটাতে|ওটাতে)\s*(?:আর\s+)?(?:কী|কি|কোন|কত|লেখা)/u,
];

const VISION_OVERRIDE_EXCLUSIONS: RegExp[] = [
  /\b(extract\s+text|ocr|transcribe|read\s+the\s+text|explain\s+this|what\s+is\s+in|describe\s+this|analyze|analyse|solve\s+this|compare\s+these|summarize|convert\s+to\s+(text|json|csv|markdown|code|steps))\b/i,
  /(?:কী\s+আছে|বুঝিয়ে\s+দাও|ব্যাখ্যা\s+করো|পড়ে\s+দাও|তুলনা\s+করো|সমাধান\s+করো|লেখা\s+বের\s+করো)/u,
];

const REASONING_INTENT_PATTERNS: RegExp[] = [
  /\b(prove|theorem|derive|step[- ]by[- ]step\s+(?:proof|solution|reasoning|derivation|analysis)|time\s+complexity|space\s+complexity|big[- ]o|system\s+design|trade[- ]?offs?|root\s+cause|debug\s+this\s+race\s+condition|architecture\s+review|formal\s+verification|algorithm\s+to\s+solve|solve\s+this\s+(?:math|equation|integral|puzzle|logic))\b/i,
  /\b(compare\s+.+\s+and\s+.+\s+in\s+depth|deep\s+analysis|think\s+carefully|reason\s+through)\b/i,
];

export function classifyRequest(params: {
  prompt: string;
  attachments?: ChatAttachment[];
  allowImplicitImageGen?: boolean;
  explicitImageGen?: boolean;
  reasoningMode?: boolean;
  hasThreadGeneratedImage?: boolean;
  hasThreadImageContext?: boolean;
}): RequestClassification {
  const {
    prompt,
    attachments = [],
    allowImplicitImageGen = true,
    explicitImageGen = false,
    reasoningMode = false,
    hasThreadGeneratedImage = false,
    hasThreadImageContext = false,
  } = params;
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

  const isTechnicalNonImageGen = TECHNICAL_IMAGE_EXCLUSIONS.some((re) =>
    re.test(trimmed)
  );
  const hasExplicitEditCue = IMAGE_EDIT_INTENT_PATTERNS.some((re) =>
    re.test(trimmed)
  );
  const hasVisionAnalysisCue = VISION_OVERRIDE_EXCLUSIONS.some((re) =>
    re.test(trimmed)
  );
  const hasImageGenCue =
    !isTechnicalNonImageGen &&
    IMAGE_GEN_INTENT_PATTERNS.some((re) => re.test(trimmed));

  // 1. Explicit Image Gen Mode with attached reference image or thread generated image -> Edit / Generate
  if (allowImplicitImageGen && explicitImageGen && !hasBinaryPdf && !hasTextDocuments) {
    const isEdit = hasImages || (hasThreadGeneratedImage && hasExplicitEditCue);
    return {
      type: isEdit ? "image_editing" : "image_generation",
      requiredCapability: "image_generation",
      hasImages,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
      isImageEdit: isEdit,
      usesThreadImageContext: !hasImages && hasThreadGeneratedImage && isEdit,
    };
  }

  // 2. Attached image(s) + visual edit instruction (e.g. change background, make cartoon, add/remove object)
  if (
    allowImplicitImageGen &&
    hasImages &&
    !hasBinaryPdf &&
    !hasTextDocuments &&
    hasExplicitEditCue &&
    !hasVisionAnalysisCue
  ) {
    return {
      type: "image_editing",
      requiredCapability: "image_generation",
      hasImages: true,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
      isImageEdit: true,
    };
  }

  // 3. Follow-up multi-turn image edit on prior generated image in this thread (no new attachment)
  if (
    allowImplicitImageGen &&
    !hasImages &&
    !hasBinaryPdf &&
    !hasTextDocuments &&
    hasThreadGeneratedImage &&
    hasExplicitEditCue &&
    !hasVisionAnalysisCue
  ) {
    return {
      type: "image_editing",
      requiredCapability: "image_generation",
      hasImages: false,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
      isImageEdit: true,
      usesThreadImageContext: true,
    };
  }

  // 4. Text-to-Image generation intent (English or Bengali)
  if (allowImplicitImageGen && !hasImages && !hasBinaryPdf && !hasTextDocuments && hasImageGenCue) {
    return {
      type: "image_generation",
      requiredCapability: "image_generation",
      hasImages: false,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
      isImageEdit: false,
    };
  }

  // 5. Image understanding / comparison with newly attached images
  if (hasImages) {
    return {
      type: "vision_analysis",
      requiredCapability: "vision",
      hasImages: true,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
    };
  }

  // 6. Follow-up question about previously uploaded or generated image in this thread
  if (
    hasThreadImageContext &&
    !hasBinaryPdf &&
    !hasTextDocuments &&
    (VISION_FOLLOWUP_PATTERNS.some((re) => re.test(trimmed)) || hasVisionAnalysisCue)
  ) {
    return {
      type: "vision_analysis",
      requiredCapability: "vision",
      hasImages: false,
      hasBinaryPdf,
      hasTextDocuments,
      requiresPermissionGate: false,
      usesThreadImageContext: true,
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

  const autoReasoningCue =
    reasoningMode || REASONING_INTENT_PATTERNS.some((re) => re.test(trimmed));

  return {
    type: "chat",
    requiredCapability: autoReasoningCue ? "reasoning" : "text_chat",
    hasImages: false,
    hasBinaryPdf: false,
    hasTextDocuments: false,
    requiresPermissionGate: false,
  };
}
