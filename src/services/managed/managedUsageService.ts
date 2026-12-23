import type {
  ManagedPublicStatus,
  ManagedUsageSnapshot,
  PersonalUsageSnapshot,
} from "../../types/jarvis";
import { readAccountJson, writeAccountJson } from "../localAccountStore";
import {
  getManagedUsageLimits,
  isManagedAiConfigured,
} from "./managedConfig";

/**
 * Returns YYYY-MM-DD in the user's local timezone so daily allowances reset
 * cleanly at local midnight.
 */
export function getLocalDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function emptyManagedSnapshot(dateKey: string): ManagedUsageSnapshot {
  return {
    dateKey,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    inputChars: 0,
    outputChars: 0,
    totalChars: 0,
    perChatRequests: {},
    lastRequestAtMs: null,
  };
}

function emptyPersonalSnapshot(dateKey: string): PersonalUsageSnapshot {
  return {
    dateKey,
    totalRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    inputChars: 0,
    outputChars: 0,
    totalChars: 0,
    lastRequestAtMs: null,
  };
}

export function getManagedUsageSnapshot(
  uid: string,
  nowMs: number = Date.now()
): ManagedUsageSnapshot {
  const todayKey = getLocalDateKey(nowMs);
  const stored = readAccountJson<ManagedUsageSnapshot | null>(
    uid,
    "managed_usage_ledger",
    null
  );
  if (!stored || stored.dateKey !== todayKey) {
    return emptyManagedSnapshot(todayKey);
  }
  return {
    ...emptyManagedSnapshot(todayKey),
    ...stored,
    perChatRequests: stored.perChatRequests || {},
  };
}

export function getPersonalUsageSnapshot(
  uid: string,
  nowMs: number = Date.now()
): PersonalUsageSnapshot {
  const todayKey = getLocalDateKey(nowMs);
  const stored = readAccountJson<PersonalUsageSnapshot | null>(
    uid,
    "personal_usage_ledger",
    null
  );
  if (!stored || stored.dateKey !== todayKey) {
    return emptyPersonalSnapshot(todayKey);
  }
  return {
    ...emptyPersonalSnapshot(todayKey),
    ...stored,
  };
}

export interface ManagedLimitCheckResult {
  allowed: boolean;
  code?:
    | "unconfigured"
    | "cooldown"
    | "daily_requests"
    | "per_chat_requests"
    | "max_input_chars"
    | "daily_chars";
  reason?: string;
  remainingDailyRequests: number;
  remainingDailyChars: number;
  cooldownRemainingMs: number;
}

export function checkManagedRequestAllowed(params: {
  uid: string;
  threadId?: string;
  inputChars: number;
  nowMs?: number;
}): ManagedLimitCheckResult {
  const { uid, threadId, inputChars, nowMs = Date.now() } = params;
  const limits = getManagedUsageLimits();
  const usage = getManagedUsageSnapshot(uid, nowMs);
  const remainingDailyRequests = Math.max(0, limits.dailyRequests - usage.totalRequests);
  const remainingDailyChars = Math.max(0, limits.dailyTotalChars - usage.totalChars);

  if (!isManagedAiConfigured()) {
    return {
      allowed: false,
      code: "unconfigured",
      reason:
        "JARVIS Managed AI is not configured in this build. Switch to Personal AI (BYOK) in Settings to use your own API key.",
      remainingDailyRequests,
      remainingDailyChars,
      cooldownRemainingMs: 0,
    };
  }

  if (limits.cooldownMs > 0 && usage.lastRequestAtMs !== null) {
    const elapsed = nowMs - usage.lastRequestAtMs;
    if (elapsed >= 0 && elapsed < limits.cooldownMs) {
      const waitMs = limits.cooldownMs - elapsed;
      return {
        allowed: false,
        code: "cooldown",
        reason: `Please wait ${Math.max(1, Math.ceil(waitMs / 1000))}s before sending another JARVIS AI request.`,
        remainingDailyRequests,
        remainingDailyChars,
        cooldownRemainingMs: waitMs,
      };
    }
  }

  if (inputChars > limits.maxInputChars) {
    return {
      allowed: false,
      code: "max_input_chars",
      reason: `This message (${inputChars.toLocaleString()} chars) exceeds the JARVIS AI per-request input limit (${limits.maxInputChars.toLocaleString()} chars). Shorten your message or switch to Personal AI (BYOK).`,
      remainingDailyRequests,
      remainingDailyChars,
      cooldownRemainingMs: 0,
    };
  }

  if (usage.totalRequests >= limits.dailyRequests) {
    return {
      allowed: false,
      code: "daily_requests",
      reason: `Daily JARVIS AI request limit reached (${limits.dailyRequests}/${limits.dailyRequests}). Your allowance resets at midnight, or you can switch to Personal AI (BYOK).`,
      remainingDailyRequests: 0,
      remainingDailyChars,
      cooldownRemainingMs: 0,
    };
  }

  if (threadId) {
    const chatCount = usage.perChatRequests[threadId] || 0;
    if (chatCount >= limits.perChatRequests) {
      return {
        allowed: false,
        code: "per_chat_requests",
        reason: `This conversation reached its JARVIS AI limit (${limits.perChatRequests} requests). Start a new chat or switch to Personal AI (BYOK).`,
        remainingDailyRequests,
        remainingDailyChars,
        cooldownRemainingMs: 0,
      };
    }
  }

  if (usage.totalChars + inputChars > limits.dailyTotalChars) {
    return {
      allowed: false,
      code: "daily_chars",
      reason: `Daily JARVIS AI character allowance reached (${remainingDailyChars.toLocaleString()} chars remaining). Resets at midnight, or switch to Personal AI (BYOK).`,
      remainingDailyRequests,
      remainingDailyChars,
      cooldownRemainingMs: 0,
    };
  }

  return {
    allowed: true,
    remainingDailyRequests,
    remainingDailyChars,
    cooldownRemainingMs: 0,
  };
}

export function enforceManagedOutputCharLimit(text: string): string {
  const limits = getManagedUsageLimits();
  if (limits.maxOutputChars <= 0 || text.length <= limits.maxOutputChars) {
    return text;
  }
  const suffix = "\n\n*[Response shortened to fit JARVIS AI output limit.]*";
  const cut = Math.max(0, limits.maxOutputChars - suffix.length);
  return `${text.slice(0, cut).trimEnd()}${suffix}`;
}

export function recordManagedRequestOutcome(params: {
  uid: string;
  threadId?: string;
  success: boolean;
  inputChars: number;
  outputChars: number;
  nowMs?: number;
}): ManagedUsageSnapshot {
  const { uid, threadId, success, inputChars, outputChars, nowMs = Date.now() } = params;
  const current = getManagedUsageSnapshot(uid, nowMs);
  const safeIn = Math.max(0, Math.round(inputChars));
  const safeOut = Math.max(0, Math.round(outputChars));
  const nextPerChat = { ...current.perChatRequests };
  if (threadId) {
    nextPerChat[threadId] = (nextPerChat[threadId] || 0) + 1;
  }
  const next: ManagedUsageSnapshot = {
    dateKey: current.dateKey,
    totalRequests: current.totalRequests + 1,
    successfulRequests: current.successfulRequests + (success ? 1 : 0),
    failedRequests: current.failedRequests + (success ? 0 : 1),
    inputChars: current.inputChars + safeIn,
    outputChars: current.outputChars + safeOut,
    totalChars: current.totalChars + safeIn + safeOut,
    perChatRequests: nextPerChat,
    lastRequestAtMs: nowMs,
  };
  writeAccountJson(uid, "managed_usage_ledger", next);
  return next;
}

export function recordPersonalRequestOutcome(params: {
  uid: string;
  success: boolean;
  inputChars: number;
  outputChars: number;
  nowMs?: number;
}): PersonalUsageSnapshot {
  const { uid, success, inputChars, outputChars, nowMs = Date.now() } = params;
  const current = getPersonalUsageSnapshot(uid, nowMs);
  const safeIn = Math.max(0, Math.round(inputChars));
  const safeOut = Math.max(0, Math.round(outputChars));
  const next: PersonalUsageSnapshot = {
    dateKey: current.dateKey,
    totalRequests: current.totalRequests + 1,
    successfulRequests: current.successfulRequests + (success ? 1 : 0),
    failedRequests: current.failedRequests + (success ? 0 : 1),
    inputChars: current.inputChars + safeIn,
    outputChars: current.outputChars + safeOut,
    totalChars: current.totalChars + safeIn + safeOut,
    lastRequestAtMs: nowMs,
  };
  writeAccountJson(uid, "personal_usage_ledger", next);
  return next;
}

/**
 * Public, redacted Managed AI status safe to render in user-facing UI.
 * Never exposes API keys, credential slots, provider names, or model IDs.
 */
export function getManagedPublicStatus(
  uid: string,
  nowMs: number = Date.now()
): ManagedPublicStatus {
  const available = isManagedAiConfigured();
  const limits = getManagedUsageLimits();
  const usage = getManagedUsageSnapshot(uid, nowMs);
  const remainingDailyRequests = Math.max(0, limits.dailyRequests - usage.totalRequests);
  const remainingDailyChars = Math.max(0, limits.dailyTotalChars - usage.totalChars);
  const cooldownRemainingMs =
    limits.cooldownMs > 0 && usage.lastRequestAtMs !== null
      ? Math.max(0, limits.cooldownMs - (nowMs - usage.lastRequestAtMs))
      : 0;

  let status: ManagedPublicStatus["status"] = "ready";
  let statusMessage = "JARVIS AI is ready for chat, reasoning, vision, documents, and images.";

  if (!available) {
    status = "unconfigured";
    statusMessage =
      "JARVIS AI is not configured in this build. Use Personal AI (BYOK) with your own API key.";
  } else if (remainingDailyRequests <= 0 || remainingDailyChars <= 0) {
    status = "limit_reached";
    statusMessage = "Daily allowance reached. Resets at midnight local time.";
  } else if (cooldownRemainingMs > 0) {
    status = "cooldown";
    statusMessage = `Ready in ${Math.max(1, Math.ceil(cooldownRemainingMs / 1000))}s.`;
  }

  return {
    mode: "managed",
    available,
    status,
    statusMessage,
    limits,
    usage,
    remainingDailyRequests,
    remainingDailyChars,
    cooldownRemainingMs,
    note: "Usage limits are stored locally in your device timezone as best-effort allowances. Personal AI (BYOK) requests are tracked separately and never count toward this limit.",
  };
}
