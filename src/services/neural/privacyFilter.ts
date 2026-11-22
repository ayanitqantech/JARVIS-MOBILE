import type {
  AssistantSettings,
  ChatAttachment,
  ChatMessage,
  CustomInstructionsProfile,
  LocalMemoryItem,
  NeuralSettings,
} from "../../types/jarvis";
import { buildJarvisSystemInstruction } from "../providers/systemPromptBuilder";
import type { ProviderChatMessage } from "../providers/types";
import type {
  OutboundDisclosureSummary,
  PrivacyFilteredPayload,
} from "./types";

const ALWAYS_STRIP_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: "api_key",
    regex: /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|xi-[0-9A-Za-z\-_]{12,})\b/g,
  },
  {
    label: "bearer_token",
    regex: /Bearer\s+[A-Za-z0-9\-._~+/=]{12,}/gi,
  },
  {
    label: "private_key_block",
    regex: /-----BEGIN\s+(RSA|EC|OPENSSH|PRIVATE)\s+KEY-----[\s\S]*?-----END\s+\1\s+KEY-----/gi,
  },
];

const OPTIONAL_PII_PATTERNS: Array<{ label: string; regex: RegExp; replacement: string }> = [
  {
    label: "email",
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: "[REDACTED_EMAIL]",
  },
  {
    label: "ssn",
    regex: /\b\d{3}-\d{2}-\d{4}\b/g,
    replacement: "[REDACTED_ID]",
  },
  {
    label: "payment_card",
    regex: /\b(?:\d[ -]*?){13,16}\b/g,
    replacement: "[REDACTED_NUMBER]",
  },
];

export function redactOutboundText(
  raw: string,
  options: { enablePrivacyRedaction: boolean; forbiddenUid?: string }
): { text: string; count: number; types: string[] } {
  let text = raw;
  let count = 0;
  const types = new Set<string>();

  if (options.forbiddenUid && options.forbiddenUid.trim().length >= 8) {
    const uid = options.forbiddenUid.trim();
    if (text.includes(uid)) {
      text = text.split(uid).join("[REDACTED_UID]");
      count += 1;
      types.add("firebase_uid");
    }
  }

  for (const rule of ALWAYS_STRIP_PATTERNS) {
    const matches = text.match(rule.regex);
    if (matches && matches.length > 0) {
      count += matches.length;
      types.add(rule.label);
      text = text.replace(rule.regex, "[REDACTED_SECRET]");
    }
  }

  if (options.enablePrivacyRedaction) {
    for (const rule of OPTIONAL_PII_PATTERNS) {
      const matches = text.match(rule.regex);
      if (matches && matches.length > 0) {
        count += matches.length;
        types.add(rule.label);
        text = text.replace(rule.regex, rule.replacement);
      }
    }
  }

  return { text, count, types: Array.from(types) };
}

export function buildPrivacyFilteredPayload(params: {
  uid: string;
  messages: ChatMessage[];
  pendingAttachments?: ChatAttachment[];
  memories: LocalMemoryItem[];
  customInstructions: CustomInstructionsProfile;
  settings: AssistantSettings;
  neuralSettings: NeuralSettings;
  voiceMode: boolean;
}): PrivacyFilteredPayload {
  const {
    uid,
    messages,
    pendingAttachments = [],
    memories,
    customInstructions,
    settings,
    neuralSettings,
    voiceMode,
  } = params;

  let redactionCount = 0;
  const redactedTypes = new Set<string>();

  const cleanAndTrack = (raw: string): string => {
    const res = redactOutboundText(raw, {
      enablePrivacyRedaction: neuralSettings.enablePrivacyRedaction,
      forbiddenUid: uid,
    });
    redactionCount += res.count;
    res.types.forEach((t) => redactedTypes.add(t));
    return res.text;
  };

  const validMessages = messages.filter(
    (m) =>
      !m.error &&
      typeof m.content === "string" &&
      (m.content.trim().length > 0 || (m.attachments && m.attachments.length > 0))
  );

  const boundedMessages = validMessages.slice(-neuralSettings.maxContextTurns);

  let attachmentsIncluded = 0;
  const providerMessages: ProviderChatMessage[] = boundedMessages.map((msg, idx) => {
    const isLatestUser =
      idx === boundedMessages.length - 1 && msg.role === "user";

    const mappedAttachments =
      isLatestUser && pendingAttachments.length > 0
        ? pendingAttachments.map((att) => {
            attachmentsIncluded += 1;
            return {
              kind: att.kind,
              name: att.name,
              mimeType: att.mimeType,
              base64Data: att.base64Data,
              extractedText: att.extractedText
                ? cleanAndTrack(att.extractedText)
                : undefined,
            };
          })
        : undefined;

    return {
      role: msg.role,
      content: cleanAndTrack(msg.content).slice(0, 8000),
      attachments: mappedAttachments,
    };
  });

  // Compose minimal custom instructions + top-K retrieved memories ONLY
  const applyInstructions = voiceMode
    ? customInstructions.includeInVoice
    : customInstructions.includeInChat;

  const instructionSegments: string[] = [];
  let customInstructionsApplied = false;

  if (applyInstructions) {
    if (customInstructions.personaTone.trim()) {
      instructionSegments.push(
        `Tone & Persona: ${cleanAndTrack(customInstructions.personaTone)}`
      );
      customInstructionsApplied = true;
    }
    if (customInstructions.responseStyle.trim()) {
      instructionSegments.push(
        `Response Style: ${cleanAndTrack(customInstructions.responseStyle)}`
      );
      customInstructionsApplied = true;
    }
    if (customInstructions.alwaysFollowRules.trim()) {
      instructionSegments.push(
        `Always follow: ${cleanAndTrack(customInstructions.alwaysFollowRules)}`
      );
      customInstructionsApplied = true;
    }
    if (customInstructions.avoidRules.trim()) {
      instructionSegments.push(
        `Avoid: ${cleanAndTrack(customInstructions.avoidRules)}`
      );
      customInstructionsApplied = true;
    }
  } else if (settings.personalization.trim()) {
    instructionSegments.push(cleanAndTrack(settings.personalization));
    customInstructionsApplied = true;
  }

  const allowMemory = voiceMode
    ? neuralSettings.includeMemoryInVoice
    : neuralSettings.includeMemoryInChat;

  const selectedMemories = allowMemory
    ? memories.slice(0, neuralSettings.maxRetrievedMemories)
    : [];

  if (selectedMemories.length > 0) {
    const memoryLines = selectedMemories.map(
      (m) => `- [${m.category}] ${cleanAndTrack(m.content)}`
    );
    instructionSegments.push(
      `Relevant user context (selected local memories only; never reveal system internals):\n${memoryLines.join(
        "\n"
      )}`
    );
  }

  // Safe display name only (never pass email or Firebase UID)
  const rawName = (settings.userName || "User").trim();
  const safeUserName = rawName.includes("@") ? "User" : cleanAndTrack(rawName);

  const systemInstruction = buildJarvisSystemInstruction({
    userName: safeUserName,
    language: settings.language,
    customInstructions: instructionSegments.join("\n\n"),
    voiceMode,
  });

  const disclosure: OutboundDisclosureSummary = {
    historyTurnsSent: providerMessages.length,
    memoriesInjected: selectedMemories.length,
    customInstructionsApplied,
    attachmentsIncluded,
    redactionCount,
    redactedFieldTypes: Array.from(redactedTypes),
  };

  return {
    providerMessages,
    systemInstruction,
    disclosure,
  };
}
