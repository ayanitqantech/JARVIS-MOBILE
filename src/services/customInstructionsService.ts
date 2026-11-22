import { DEFAULT_CUSTOM_INSTRUCTIONS } from "../constants/jarvisDefaults";
import type { CustomInstructionsProfile } from "../types/jarvis";
import { readAccountJson, writeAccountJson } from "./localAccountStore";
import { containsSensitiveSecretOrPii } from "./memoryService";

export function getCustomInstructions(uid: string): CustomInstructionsProfile {
  const stored = readAccountJson<Partial<CustomInstructionsProfile>>(
    uid,
    "instructions",
    {}
  );
  return {
    ...DEFAULT_CUSTOM_INSTRUCTIONS,
    ...stored,
    personaTone: String(
      stored.personaTone ?? DEFAULT_CUSTOM_INSTRUCTIONS.personaTone
    ).slice(0, 240),
    responseStyle: String(
      stored.responseStyle ?? DEFAULT_CUSTOM_INSTRUCTIONS.responseStyle
    ).slice(0, 800),
    alwaysFollowRules: String(
      stored.alwaysFollowRules ?? DEFAULT_CUSTOM_INSTRUCTIONS.alwaysFollowRules
    ).slice(0, 1500),
    avoidRules: String(
      stored.avoidRules ?? DEFAULT_CUSTOM_INSTRUCTIONS.avoidRules
    ).slice(0, 800),
    includeInChat:
      typeof stored.includeInChat === "boolean"
        ? stored.includeInChat
        : DEFAULT_CUSTOM_INSTRUCTIONS.includeInChat,
    includeInVoice:
      typeof stored.includeInVoice === "boolean"
        ? stored.includeInVoice
        : DEFAULT_CUSTOM_INSTRUCTIONS.includeInVoice,
    updatedAtMs: Number(stored.updatedAtMs) || 0,
  };
}

export function saveCustomInstructions(
  uid: string,
  patch: Partial<CustomInstructionsProfile>
): CustomInstructionsProfile {
  const current = getCustomInstructions(uid);
  const candidateFields = [
    patch.personaTone,
    patch.responseStyle,
    patch.alwaysFollowRules,
    patch.avoidRules,
  ].filter((v): v is string => typeof v === "string");

  if (candidateFields.some((v) => containsSensitiveSecretOrPii(v))) {
    throw new Error(
      "API keys, tokens, or sensitive credentials must not be placed inside Custom Instructions."
    );
  }

  const next: CustomInstructionsProfile = {
    ...current,
    ...patch,
    personaTone: String(patch.personaTone ?? current.personaTone)
      .trim()
      .slice(0, 240),
    responseStyle: String(patch.responseStyle ?? current.responseStyle)
      .trim()
      .slice(0, 800),
    alwaysFollowRules: String(
      patch.alwaysFollowRules ?? current.alwaysFollowRules
    )
      .trim()
      .slice(0, 1500),
    avoidRules: String(patch.avoidRules ?? current.avoidRules)
      .trim()
      .slice(0, 800),
    updatedAtMs: Date.now(),
  };

  writeAccountJson(uid, "instructions", next);
  return next;
}

export function resetCustomInstructions(uid: string): CustomInstructionsProfile {
  const reset: CustomInstructionsProfile = {
    ...DEFAULT_CUSTOM_INSTRUCTIONS,
    updatedAtMs: Date.now(),
  };
  writeAccountJson(uid, "instructions", reset);
  return reset;
}
