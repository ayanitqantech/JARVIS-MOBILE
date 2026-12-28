import type { ChatAttachment } from "../../types/jarvis";
import { parseExplicitAgentSlashCommand } from "../agents/agentOrchestrator";
import { CALCULATOR_AGENT_ID } from "../agents/agents/calculatorAgent";
import { CLOCK_AGENT_ID } from "../agents/agents/clockAgent";
import { UNIT_CONVERTER_AGENT_ID } from "../agents/agents/unitConverterAgent";
import type { RequestClassification } from "./types";

export interface LocalOfflineAgentIntentMatch {
  readonly agentId:
    | typeof CALCULATOR_AGENT_ID
    | typeof CLOCK_AGENT_ID
    | typeof UNIT_CONVERTER_AGENT_ID;
  readonly input: Record<string, unknown>;
  readonly explicit: boolean;
}

const ARITHMETIC_EXPRESSION_PATTERN =
  /^\s*(?:(?:sqrt|abs|round|floor|ceil|sin|cos|tan|log|ln)\s*\(|[\d(+\-.\s×÷−*/%^)])+$/i;

const UNIT_CONVERSION_PATTERN =
  /^\s*(-?\d+(?:\.\d+)?)\s*(°?[a-zA-Z²/]+)\s+(?:to|in|into)\s+(°?[a-zA-Z²/]+)\s*\??\s*$/i;

const CLOCK_QUERY_PATTERN =
  /^(?:what(?:'s|\s+is)\s+the\s+(?:current\s+)?time(?:\s+now)?|current\s+time|time\s+now|what\s+time\s+is\s+it)\s*\??\s*$/i;

/**
 * Conservatively detects explicit slash commands or unambiguous offline
 * deterministic intents (`local.calculator`, `local.clock`, `local.unit_converter`).
 * Never hijacks casual conversation, coding questions, or restricted device actions.
 */
export function detectLocalOfflineAgentIntent(
  prompt: string
): LocalOfflineAgentIntentMatch | null {
  const trimmed = (prompt || "").trim();
  if (!trimmed || trimmed.length < 2) return null;

  if (RESTRICTED_DEVICE_ACTION_PATTERNS.some((re) => re.test(trimmed))) {
    return null;
  }

  const slash = parseExplicitAgentSlashCommand(trimmed);
  if (slash) {
    if (slash.command === "calc" || slash.command === "calculate") {
      if (!slash.rawArgs) return null;
      return {
        agentId: CALCULATOR_AGENT_ID,
        input: { expression: slash.rawArgs },
        explicit: true,
      };
    }
    if (slash.command === "time" || slash.command === "clock") {
      const tz = slash.rawArgs.trim();
      return {
        agentId: CLOCK_AGENT_ID,
        input: tz ? { timezone: tz } : {},
        explicit: true,
      };
    }
    if (slash.command === "convert") {
      const m = UNIT_CONVERSION_PATTERN.exec(slash.rawArgs);
      if (!m) return null;
      return {
        agentId: UNIT_CONVERTER_AGENT_ID,
        input: { value: Number(m[1]), from: m[2], to: m[3] },
        explicit: true,
      };
    }
    return null;
  }

  if (CLOCK_QUERY_PATTERN.test(trimmed)) {
    return {
      agentId: CLOCK_AGENT_ID,
      input: {},
      explicit: false,
    };
  }

  const conv = UNIT_CONVERSION_PATTERN.exec(trimmed);
  if (conv) {
    const fromLower = conv[2].toLowerCase();
    const toLower = conv[3].toLowerCase();
    // Avoid hijacking natural English like "5 ways to learn"
    if (fromLower !== "ways" && toLower !== "learn" && fromLower !== "times") {
      return {
        agentId: UNIT_CONVERTER_AGENT_ID,
        input: { value: Number(conv[1]), from: conv[2], to: conv[3] },
        explicit: false,
      };
    }
  }

  // Must contain at least one digit AND at least one arithmetic operator/function
  if (
    /\d/.test(trimmed) &&
    /[+\-*/%^×÷−]|(?:sqrt|abs|round|floor|ceil|sin|cos|tan|log|ln)\s*\(/i.test(
      trimmed
    ) &&
    ARITHMETIC_EXPRESSION_PATTERN.test(trimmed)
  ) {
    return {
      agentId: CALCULATOR_AGENT_ID,
      input: { expression: trimmed },
      explicit: false,
    };
  }

  return null;
}

export interface WebSearchIntentMatch {
  readonly shouldSearch: boolean;
  readonly query: string;
  readonly explicit: boolean;
}

const WEB_SEARCH_EXPLICIT_SLASH_COMMANDS: ReadonlySet<string> = new Set([
  "search",
  "web",
  "lookup",
]);

const WEB_SEARCH_EXCLUSION_PATTERNS: readonly RegExp[] = [
  /^\s*(hi|hello|hey|thanks|thank\s+you|good\s+(morning|afternoon|evening|night)|bye|ok|okay|yes|no)\b[!?.]*\s*$/i,
  /\b(calculate|compute|evaluate|convert\s+\d|what\s+time\s+is\s+it|current\s+time|set\s+(?:a\s+)?timer)\b/i,
  /^\s*[\d\s+\-*/().^%=]+\s*$/,
  /\b(write|fix|debug|refactor|explain)\s+(this|my|the)?\s*(code|function|bug|error|component|sql|regex)\b/i,
  /^\s*\/(?!search\b|web\b|lookup\b)[a-z]/i,
];

const WEB_SEARCH_INTENT_PATTERNS: readonly RegExp[] = [
  /^(?:please\s+|can\s+you\s+|could\s+you\s+)?search(?:\s+the)?\s+(?:web|internet|online)\s+(?:for|about)\s+(.+)$/i,
  /^(?:please\s+|can\s+you\s+|could\s+you\s+)?search\s+(?:for|about)\s+(.+)$/i,
  /^(?:please\s+|can\s+you\s+|could\s+you\s+)?look\s+up\s+(.+)$/i,
  /^(?:please\s+|can\s+you\s+|could\s+you\s+)?find\s+(?:information|info|details|facts|articles|sources|reliable\s+sources)\s+(?:about|on|for)\s+(.+?)(?:\s+on\s+the\s+(?:web|internet|online))?$/i,
  /^(?:what\s+(?:is|are)\s+the\s+)?(latest|recent|current)\s+(?:news|updates|developments|reports)\s+(?:about|on|for|regarding)\s+(.+)$/i,
  /^(?:what(?:'s|\s+is)\s+happening\s+(?:in|with|today\s+in)\s+)(.+)$/i,
  /^(?:today'?s|breaking)\s+news\s+(?:about|on|from|in)\s+(.+)$/i,
  /^(?:please\s+|can\s+you\s+|could\s+you\s+)?check\s+online\s+(?:for|about)\s+(.+)$/i,
  // Bengali explicit search & news intents
  /^(.+?)\s+(?:সম্পর্কে|ব্যাপারে|নিয়ে|নিয়ে)?\s*(?:ওয়েব\s*সার্চ|ওয়েব\s*সার্চ|সার্চ|খুঁজে\s*(?:দাও|বের\s*করো|দেখো)|ইন্টারনেটে\s*খুঁজে\s*(?:দাও|বের\s*করো))$/u,
  /^(?:সাম্প্রতিক|সর্বশেষ|তাজা|আজকের)\s+(?:খবর|সংবাদ|আপডেট|তথ্য)\s+(.+)$/u,
];

function cleanExtractedQuery(raw: string): string {
  return raw
    .replace(/\s+on\s+the\s+(?:web|internet|online)\s*[?.!]*$/i, "")
    .replace(/^[:"'`]+|[:"'`?.!]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/**
 * Conservatively detects whether a normal Chat prompt clearly asks for
 * external / web-sourced information. Never triggers on bare questions,
 * casual conversation, math, coding help, or restricted device actions.
 */
export function detectWebSearchIntent(prompt: string): WebSearchIntentMatch {
  const trimmed = (prompt || "").trim();
  if (!trimmed || trimmed.length < 3) {
    return { shouldSearch: false, query: "", explicit: false };
  }

  // Respect explicit slash commands via the existing Phase 2 parser.
  const slash = parseExplicitAgentSlashCommand(trimmed);
  if (slash && WEB_SEARCH_EXPLICIT_SLASH_COMMANDS.has(slash.command)) {
    const query = cleanExtractedQuery(slash.rawArgs);
    if (!query) {
      return { shouldSearch: false, query: "", explicit: true };
    }
    return { shouldSearch: true, query, explicit: true };
  }

  // Never hijack restricted device actions (local_gate handles them).
  if (RESTRICTED_DEVICE_ACTION_PATTERNS.some((re) => re.test(trimmed))) {
    return { shouldSearch: false, query: "", explicit: false };
  }

  // Never hijack casual chat, math, or coding prompts.
  if (WEB_SEARCH_EXCLUSION_PATTERNS.some((re) => re.test(trimmed))) {
    return { shouldSearch: false, query: "", explicit: false };
  }

  for (let i = 0; i < WEB_SEARCH_INTENT_PATTERNS.length; i += 1) {
    const match = WEB_SEARCH_INTENT_PATTERNS[i].exec(trimmed);
    if (!match) continue;
    // Pattern for "(latest|recent|current) news about X" captures modifier in group 1 and topic in group 2.
    const rawCandidate =
      match.length >= 3 && match[2]
        ? `${match[1]} news ${match[2]}`
        : match[1] || "";
    const query = cleanExtractedQuery(rawCandidate);
    if (query.length >= 2) {
      return { shouldSearch: true, query, explicit: false };
    }
  }

  return { shouldSearch: false, query: "", explicit: false };
}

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
