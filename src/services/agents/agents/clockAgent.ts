/**
 * Local Offline Clock & Timezone Agent (`local.clock`).
 *
 * Uses standard `Intl.DateTimeFormat` with IANA timezone validation.
 * Zero network dependency, zero background services, deterministic via `context.nowMs`.
 */

import type { AgentRegistry } from "../agentRegistry";
import { buildAgentErrorResult } from "../resultFormatter";
import type { AgentDefinition, AgentResult } from "../types";

export const CLOCK_AGENT_ID = "local.clock";

export function isValidIanaTimezone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export function formatClockSnapshot(
  nowMs: number,
  timeZone: string,
  locale: string
): {
  timeText: string;
  dateText: string;
  weekday: string;
  isoUtc: string;
  timeZone: string;
  locale: string;
} {
  const date = new Date(nowMs);
  const safeLocale = locale.trim() || "en-US";
  const timeText = new Intl.DateTimeFormat(safeLocale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(date);
  const dateText = new Intl.DateTimeFormat(safeLocale, {
    timeZone,
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(date);
  const weekday = new Intl.DateTimeFormat(safeLocale, {
    timeZone,
    weekday: "long",
  }).format(date);

  return {
    timeText,
    dateText,
    weekday,
    isoUtc: date.toISOString(),
    timeZone,
    locale: safeLocale,
  };
}

export function createClockAgentDefinition(): AgentDefinition {
  return {
    metadata: {
      id: CLOCK_AGENT_ID,
      name: "Local Clock",
      version: "1.0.0",
      description:
        "Returns accurate local or IANA timezone date, time, and weekday offline.",
      capabilities: ["clock", "time", "date", "timezone"],
      requiresNetwork: false,
    },
    permissionPolicy: {
      permissions: ["none"],
      requiresConfirmation: false,
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        timezone: {
          type: "string",
          required: false,
          minLength: 1,
          maxLength: 64,
          description: "Optional IANA timezone name (e.g. Asia/Dhaka, UTC, America/New_York).",
        },
        locale: {
          type: "string",
          required: false,
          minLength: 2,
          maxLength: 20,
          description: "Optional BCP-47 locale tag for formatting.",
        },
      },
    },
    outputSchema: { kind: "clock", version: 1 },
    config: {
      enabled: true,
      timeoutMs: 500,
      maxRetries: 0,
      cache: { enabled: false, ttlMs: 0 },
    },
    async execute(input, context): Promise<AgentResult> {
      const start = Date.now();
      const requestedTz =
        typeof input.timezone === "string" && input.timezone.trim()
          ? input.timezone.trim()
          : context.timezone || "UTC";

      if (!isValidIanaTimezone(requestedTz)) {
        return buildAgentErrorResult({
          agentId: CLOCK_AGENT_ID,
          status: "failed",
          code: "invalid_input",
          userMessage: `Invalid IANA timezone "${requestedTz}".`,
          retryable: false,
          latencyMs: Date.now() - start,
        });
      }

      const locale =
        typeof input.locale === "string" && input.locale.trim()
          ? input.locale.trim()
          : context.locale || "en-US";

      const snapshot = formatClockSnapshot(context.nowMs, requestedTz, locale);
      return {
        ok: true,
        agentId: CLOCK_AGENT_ID,
        status: "succeeded",
        kind: "clock",
        summaryText: `Current time (${snapshot.timeZone}): **${snapshot.timeText}** — ${snapshot.weekday}, ${snapshot.dateText}`,
        data: snapshot,
        untrustedExternalContent: false,
        latencyMs: Date.now() - start,
      };
    },
  };
}

export function registerClockAgent(registry: AgentRegistry): void {
  registry.register(createClockAgentDefinition());
}
