import type {
  ManagedPublicStatus,
  ManagedUsageSnapshot,
  PersonalUsageSnapshot,
} from "../../types/jarvis";
import { readAccountJson, writeAccountJson } from "../localAccountStore";
import {
  getCachedPlatformConfig,
  isCachedCallerAdmin,
} from "../platform/platformConfigService";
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

/**
 * Returns YYYY-MM in the user's local timezone for monthly allowance tracking.
 */
export function getLocalMonthKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

function emptyManagedSnapshot(dateKey: string, monthKey: string): ManagedUsageSnapshot {
  return {
    dateKey,
    monthKey,
    totalRequests: 0,
    monthlyRequests: 0,
    successfulRequests: 0,
    failedRequests: 0,
    inputChars: 0,
    outputChars: 0,
    totalChars: 0,
    monthlyChars: 0,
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
  const monthKey = getLocalMonthKey(nowMs);
  const stored = readAccountJson<ManagedUsageSnapshot | null>(
    uid,
    "managed_usage_ledger",
    null
  );
  if (!stored) {
    return emptyManagedSnapshot(todayKey, monthKey);
  }

  const storedMonthKey =
    stored.monthKey || (typeof stored.dateKey === "string" ? stored.dateKey.slice(0, 7) : "");
  const sameMonth = storedMonthKey === monthKey;
  const carriedMonthlyRequests = sameMonth
    ? stored.monthlyRequests ?? stored.totalRequests ?? 0
    : 0;
  const carriedMonthlyChars = sameMonth
    ? stored.monthlyChars ?? stored.totalChars ?? 0
    : 0;

  if (stored.dateKey !== todayKey) {
    return {
      ...emptyManagedSnapshot(todayKey, monthKey),
      monthlyRequests: carriedMonthlyRequests,
      monthlyChars: carriedMonthlyChars,
    };
  }
  return {
    ...emptyManagedSnapshot(todayKey, monthKey),
    ...stored,
    monthKey,
    monthlyRequests: carriedMonthlyRequests,
    monthlyChars: carriedMonthlyChars,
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
    | "maintenance"
    | "cooldown"
    | "daily_requests"
    | "monthly_requests"
    | "per_chat_requests"
    | "max_input_chars"
    | "daily_chars"
    | "monthly_chars";
  reason?: string;
  remainingDailyRequests: number;
  remainingMonthlyRequests?: number;
  remainingDailyChars: number;
  remainingMonthlyChars?: number;
  cooldownRemainingMs: number;
}

export function checkManagedRequestAllowed(params: {
  uid: string;
  threadId?: string;
  inputChars: number;
  nowMs?: number;
  isAdmin?: boolean;
}): ManagedLimitCheckResult {
  const { uid, threadId, inputChars, nowMs = Date.now(), isAdmin } = params;
  const effectiveAdmin = Boolean(isAdmin ?? isCachedCallerAdmin());
  const limits = getManagedUsageLimits({ isAdmin: effectiveAdmin });
  const usage = getManagedUsageSnapshot(uid, nowMs);
  const remoteConfig = getCachedPlatformConfig();

  const remainingDailyRequests = Math.max(0, limits.dailyRequests - usage.totalRequests);
  const remainingDailyChars = Math.max(0, limits.dailyTotalChars - usage.totalChars);
  const remainingMonthlyRequests =
    limits.monthlyRequests !== undefined
      ? Math.max(0, limits.monthlyRequests - (usage.monthlyRequests ?? usage.totalRequests))
      : undefined;
  const remainingMonthlyChars =
    limits.monthlyTotalChars !== undefined
      ? Math.max(0, limits.monthlyTotalChars - (usage.monthlyChars ?? usage.totalChars))
      : undefined;

  if (!isManagedAiConfigured()) {
    return {
      allowed: false,
      code: "unconfigured",
      reason:
        "JARVIS Managed AI is not configured in this build. Switch to Personal AI (BYOK) in Settings to use your own API key.",
      remainingDailyRequests,
      remainingMonthlyRequests,
      remainingDailyChars,
      remainingMonthlyChars,
      cooldownRemainingMs: 0,
    };
  }

  if (remoteConfig?.maintenance?.enabled && !effectiveAdmin) {
    return {
      allowed: false,
      code: "maintenance",
      reason:
        remoteConfig.maintenance.message ||
        "JARVIS AI is currently undergoing scheduled maintenance. Please try again shortly.",
      remainingDailyRequests,
      remainingMonthlyRequests,
      remainingDailyChars,
      remainingMonthlyChars,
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
        remainingMonthlyRequests,
        remainingDailyChars,
        remainingMonthlyChars,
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
      remainingMonthlyRequests,
      remainingDailyChars,
      remainingMonthlyChars,
      cooldownRemainingMs: 0,
    };
  }

  if (usage.totalRequests >= limits.dailyRequests) {
    return {
      allowed: false,
      code: "daily_requests",
      reason: `Daily JARVIS AI request limit reached (${limits.dailyRequests}/${limits.dailyRequests}). Your allowance resets at midnight, or you can switch to Personal AI (BYOK).`,
      remainingDailyRequests: 0,
      remainingMonthlyRequests,
      remainingDailyChars,
      remainingMonthlyChars,
      cooldownRemainingMs: 0,
    };
  }

  if (
    limits.monthlyRequests !== undefined &&
    (usage.monthlyRequests ?? usage.totalRequests) >= limits.monthlyRequests
  ) {
    return {
      allowed: false,
      code: "monthly_requests",
      reason: `Monthly JARVIS AI request limit reached (${limits.monthlyRequests.toLocaleString()} requests). Your allowance resets next month, or you can switch to Personal AI (BYOK).`,
      remainingDailyRequests,
      remainingMonthlyRequests: 0,
      remainingDailyChars,
      remainingMonthlyChars,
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
        remainingMonthlyRequests,
        remainingDailyChars,
        remainingMonthlyChars,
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
      remainingMonthlyRequests,
      remainingDailyChars,
      remainingMonthlyChars,
      cooldownRemainingMs: 0,
    };
  }

  if (
    limits.monthlyTotalChars !== undefined &&
    (usage.monthlyChars ?? usage.totalChars) + inputChars > limits.monthlyTotalChars
  ) {
    return {
      allowed: false,
      code: "monthly_chars",
      reason: `Monthly JARVIS AI character allowance reached (${(remainingMonthlyChars ?? 0).toLocaleString()} chars remaining). Resets next month, or switch to Personal AI (BYOK).`,
      remainingDailyRequests,
      remainingMonthlyRequests,
      remainingDailyChars,
      remainingMonthlyChars,
      cooldownRemainingMs: 0,
    };
  }

  return {
    allowed: true,
    remainingDailyRequests,
    remainingMonthlyRequests,
    remainingDailyChars,
    remainingMonthlyChars,
    cooldownRemainingMs: 0,
  };
}

export function enforceManagedOutputCharLimit(
  text: string,
  options?: { isAdmin?: boolean }
): string {
  const limits = getManagedUsageLimits({
    isAdmin: Boolean(options?.isAdmin ?? isCachedCallerAdmin()),
  });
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
    monthKey: current.monthKey || getLocalMonthKey(nowMs),
    totalRequests: current.totalRequests + 1,
    monthlyRequests: (current.monthlyRequests ?? current.totalRequests) + 1,
    successfulRequests: current.successfulRequests + (success ? 1 : 0),
    failedRequests: current.failedRequests + (success ? 0 : 1),
    inputChars: current.inputChars + safeIn,
    outputChars: current.outputChars + safeOut,
    totalChars: current.totalChars + safeIn + safeOut,
    monthlyChars: (current.monthlyChars ?? current.totalChars) + safeIn + safeOut,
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
  const isAdminTier = isCachedCallerAdmin();
  const available = isManagedAiConfigured();
  const remoteConfig = getCachedPlatformConfig();
  const limits = getManagedUsageLimits({ isAdmin: isAdminTier });
  const usage = getManagedUsageSnapshot(uid, nowMs);
  const remainingDailyRequests = Math.max(0, limits.dailyRequests - usage.totalRequests);
  const remainingDailyChars = Math.max(0, limits.dailyTotalChars - usage.totalChars);
  const remainingMonthlyRequests =
    limits.monthlyRequests !== undefined
      ? Math.max(0, limits.monthlyRequests - (usage.monthlyRequests ?? usage.totalRequests))
      : undefined;
  const remainingMonthlyChars =
    limits.monthlyTotalChars !== undefined
      ? Math.max(0, limits.monthlyTotalChars - (usage.monthlyChars ?? usage.totalChars))
      : undefined;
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
  } else if (remoteConfig?.maintenance?.enabled && !isAdminTier) {
    status = "maintenance";
    statusMessage =
      remoteConfig.maintenance.message ||
      "JARVIS AI is currently undergoing scheduled maintenance. Please try again shortly.";
  } else if (
    remainingDailyRequests <= 0 ||
    remainingDailyChars <= 0 ||
    (remainingMonthlyRequests !== undefined && remainingMonthlyRequests <= 0) ||
    (remainingMonthlyChars !== undefined && remainingMonthlyChars <= 0)
  ) {
    status = "limit_reached";
    statusMessage =
      remainingMonthlyRequests !== undefined && remainingMonthlyRequests <= 0
        ? "Monthly allowance reached. Resets next month."
        : "Daily allowance reached. Resets at midnight local time.";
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
    remainingMonthlyRequests,
    remainingDailyChars,
    remainingMonthlyChars,
    cooldownRemainingMs,
    isAdminTier,
    note: "Early-launch allowances are stored locally as best-effort limits and remain subject to real upstream AI provider rate limits and free-tier restrictions. Personal AI (BYOK) requests are tracked separately and never count toward this limit.",
  };
}
