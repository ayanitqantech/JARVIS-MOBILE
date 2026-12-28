/**
 * Central Agent Orchestrator for the JARVIS Mobile Agent Ecosystem (Phase 2).
 *
 * Coordinates Agent selection, strict parameter validation, permission
 * evaluation, optional TTL caching, timeout/abort lifecycle control, bounded
 * transient retries, malformed-output normalization, sanitization, and
 * execution tracing without coupling to React UI or specific AI providers.
 *
 * Security invariants:
 * - Zero dynamic code evaluation, shell execution, or dynamic code loading.
 * - Executes ONLY Agents explicitly registered in the controlled `AgentRegistry`.
 * - Enforces `validateAgentParameters()` before invoking any Agent handler.
 * - Enforces `evaluateAgentPermissions()` (and respects upstream `local_gate`
 *   blocks) with no bypass path.
 * - Prevents recursive execution triggered by untrusted external content.
 * - Deep-freezes validated parameters before passing them to Agent handlers.
 * - Caps caller timeout overrides so callers cannot bypass Agent timeout ceilings.
 * - Sanitizes traces and error messages so credentials/API keys are never exposed.
 */

import { AgentRegistry, createAgentRegistry } from "./agentRegistry";
import {
  ensureDefaultAgentsRegistered,
  ensureLocalOfflineAgentsRegistered,
} from "./bootstrapAgents";
import { AgentCacheStore, createAgentCacheStore } from "./cacheStore";
import { validateAgentParameters } from "./parameterValidator";
import { evaluateAgentPermissions } from "./permissionManager";
import {
  buildAgentErrorResult,
  formatAgentResult,
  normalizeAndValidateAgentResult,
  redactAgentText,
  type FormattedAgentOutput,
} from "./resultFormatter";
import type {
  AgentDefinition,
  AgentErrorCode,
  AgentExecutionContext,
  AgentExecutionStatus,
  AgentResult,
  PublicAgentDescriptor,
} from "./types";

const MAX_ORCHESTRATOR_TIMEOUT_MS = 120_000;
const MAX_ALLOWED_RETRIES = 5;
const DEFAULT_MAX_CONCURRENT_EXECUTIONS = 16;
const DEFAULT_RETRY_BASE_DELAY_MS = 25;
const MAX_TRACES_PER_UID = 30;
const DEFAULT_LOCALE = "en";

const SLASH_COMMAND_PATTERN = /^\/([a-z][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/i;

export type AgentOrchestratorLifecycleStatus =
  | "idle"
  | "resolving"
  | "validating"
  | "permission_check"
  | "running"
  | "sanitizing"
  | "succeeded"
  | "timed_out"
  | "denied"
  | "offline"
  | "rate_limited"
  | "failed";

export interface AgentExecutionRequest {
  readonly requestId?: string;
  readonly uid: string;
  readonly agentId?: string;
  readonly capability?: string;
  readonly input: unknown;
  readonly locale?: string;
  readonly timezone?: string;
  readonly isOnline?: boolean;
  readonly userConfirmed?: boolean;
  readonly upstreamGateBlocked?: boolean;
  readonly upstreamGateReason?: string;
  readonly signal?: AbortSignal;
  /** Optional caller timeout (can only tighten, never exceed, Agent timeoutMs). */
  readonly timeoutMs?: number;
  readonly skipCache?: boolean;
  /** Internal recursion / untrusted-chain guard. Caller cannot bypass this. */
  readonly executionDepth?: number;
  readonly triggeredByUntrustedContent?: boolean;
  readonly onStatusChange?: (
    status: AgentOrchestratorLifecycleStatus,
    detail?: string
  ) => void;
}

export interface AgentOrchestratorExecutionTrace {
  readonly requestId: string;
  readonly agentId: string;
  readonly finalStatus: AgentOrchestratorLifecycleStatus;
  readonly statusHistory: readonly AgentOrchestratorLifecycleStatus[];
  readonly attempts: number;
  readonly latencyMs: number;
  readonly cacheHit: boolean;
  readonly errorCode?: AgentErrorCode;
  readonly untrustedExternalContent: boolean;
  readonly startedAtMs: number;
  readonly completedAtMs: number;
}

export interface AgentExecutionResponse {
  readonly requestId: string;
  readonly result: AgentResult;
  readonly formatted: FormattedAgentOutput;
  readonly trace: AgentOrchestratorExecutionTrace;
}

export interface AgentOrchestratorOptions {
  readonly registry?: AgentRegistry;
  readonly cacheStore?: AgentCacheStore;
  readonly nowMs?: () => number;
  readonly maxConcurrentExecutions?: number;
  readonly retryBaseDelayMs?: number;
  readonly defaultTimezone?: string;
  readonly isOnline?: () => boolean;
}

export interface SlashCommandMatch {
  readonly command: string;
  readonly rawArgs: string;
}

function defaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function defaultIsOnline(): boolean {
  if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
    return navigator.onLine;
  }
  return true;
}

function generateRequestId(now: number): string {
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `agreq_${now}_${randomPart}`;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError";
}

function isTransientThrownError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const retryable = (err as { retryable?: unknown }).retryable;
  if (retryable === true) return true;
  const statusCode = (err as { statusCode?: unknown }).statusCode;
  if (
    typeof statusCode === "number" &&
    (statusCode === 429 || (statusCode >= 500 && statusCode <= 599))
  ) {
    return true;
  }
  return false;
}

function deepFreezeValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value as object)) return value;
  seen.add(value as object);
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeValue(item, seen);
    }
    return Object.freeze(value);
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    deepFreezeValue((value as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
}

function canonicalizeForCacheKey(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeForCacheKey(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const sortedKeys = Object.keys(obj).sort();
  const pairs = sortedKeys.map(
    (key) => `${JSON.stringify(key)}:${canonicalizeForCacheKey(obj[key])}`
  );
  return `{${pairs.join(",")}}`;
}

function buildCacheKey(agentId: string, validatedInput: Record<string, unknown>): string {
  return `orch:v1:${agentId}:${canonicalizeForCacheKey(validatedInput)}`;
}

function sleepWithAbort(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (delayMs <= 0) return Promise.resolve(!signal?.aborted);
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Parses an explicit leading slash command (e.g., `/weather Dhaka`).
 * Pure helper; does NOT execute or hardcode any Agent implementations.
 */
export function parseExplicitAgentSlashCommand(
  prompt: string
): SlashCommandMatch | null {
  if (typeof prompt !== "string") return null;
  const trimmed = prompt.trim();
  const match = SLASH_COMMAND_PATTERN.exec(trimmed);
  if (!match) return null;
  return {
    command: match[1].toLowerCase(),
    rawArgs: (match[2] ?? "").trim(),
  };
}

/**
 * Builds a safe public Agent catalog from enabled registered descriptors
 * for future LLM-assisted tool selection. Never includes handlers or secrets.
 */
export function buildAgentCatalogForPrompt(
  registry: AgentRegistry
): readonly {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly capabilities: readonly string[];
  readonly requiresNetwork: boolean;
  readonly requiresConfirmation: boolean;
}[] {
  const descriptors: readonly PublicAgentDescriptor[] = registry.listDescriptors({
    enabledOnly: true,
  });
  return Object.freeze(
    descriptors.map((desc) =>
      Object.freeze({
        id: desc.metadata.id,
        name: desc.metadata.name,
        description: redactAgentText(desc.metadata.description, 240),
        capabilities: desc.metadata.capabilities,
        requiresNetwork: desc.metadata.requiresNetwork,
        requiresConfirmation: desc.permissionPolicy.requiresConfirmation,
      })
    )
  );
}

export class AgentOrchestrator {
  readonly registry: AgentRegistry;
  private readonly cacheStore?: AgentCacheStore;
  private readonly nowMs: () => number;
  private readonly maxConcurrentExecutions: number;
  private readonly retryBaseDelayMs: number;
  private readonly getDefaultTimezone: () => string;
  private readonly getIsOnline: () => boolean;
  private readonly tracesByUid = new Map<string, AgentOrchestratorExecutionTrace[]>();
  private activeExecutions = 0;

  constructor(options: AgentOrchestratorOptions = {}) {
    this.registry = options.registry ?? createAgentRegistry();
    this.cacheStore = options.cacheStore;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.maxConcurrentExecutions =
      typeof options.maxConcurrentExecutions === "number" &&
      Number.isInteger(options.maxConcurrentExecutions) &&
      options.maxConcurrentExecutions > 0
        ? options.maxConcurrentExecutions
        : DEFAULT_MAX_CONCURRENT_EXECUTIONS;
    this.retryBaseDelayMs =
      typeof options.retryBaseDelayMs === "number" &&
      Number.isFinite(options.retryBaseDelayMs) &&
      options.retryBaseDelayMs >= 0
        ? options.retryBaseDelayMs
        : DEFAULT_RETRY_BASE_DELAY_MS;
    this.getDefaultTimezone = options.defaultTimezone
      ? () => options.defaultTimezone!
      : defaultTimezone;
    this.getIsOnline = options.isOnline ?? defaultIsOnline;
  }

  get activeCount(): number {
    return this.activeExecutions;
  }

  getTraces(uid: string): readonly AgentOrchestratorExecutionTrace[] {
    if (typeof uid !== "string" || !uid.trim()) return Object.freeze([]);
    return Object.freeze([...(this.tracesByUid.get(uid.trim()) ?? [])]);
  }

  clearTraces(uid: string): void {
    if (typeof uid !== "string" || !uid.trim()) return;
    this.tracesByUid.delete(uid.trim());
  }

  async execute(request: AgentExecutionRequest): Promise<AgentExecutionResponse> {
    const startedAtMs = this.nowMs();
    const requestId =
      request &&
      typeof request.requestId === "string" &&
      request.requestId.trim().length > 0
        ? redactAgentText(request.requestId.trim(), 80)
        : generateRequestId(startedAtMs);

    const statusHistory: AgentOrchestratorLifecycleStatus[] = ["idle"];
    const transition = (
      status: AgentOrchestratorLifecycleStatus,
      detail?: string
    ): void => {
      statusHistory.push(status);
      try {
        request?.onStatusChange?.(status, detail);
      } catch {
        // Observer callbacks must never break execution control flow.
      }
    };

    const safeUid =
      request && typeof request.uid === "string" ? request.uid.trim() : "";

    const finish = (
      agentId: string,
      result: AgentResult,
      finalStatus: AgentOrchestratorLifecycleStatus,
      attempts: number,
      cacheHit: boolean
    ): AgentExecutionResponse => {
      const completedAtMs = this.nowMs();
      const latencyMs = Math.max(0, Math.round(completedAtMs - startedAtMs));
      const finalResult: AgentResult = Object.freeze({
        ...result,
        latencyMs,
      });

      if (statusHistory[statusHistory.length - 1] !== finalStatus) {
        transition(finalStatus, finalResult.error?.code);
      }

      const formatted = formatAgentResult(finalResult, {
        requestId,
        recordedAtMs: completedAtMs,
      });

      const trace: AgentOrchestratorExecutionTrace = Object.freeze({
        requestId,
        agentId,
        finalStatus,
        statusHistory: Object.freeze([...statusHistory]),
        attempts,
        latencyMs,
        cacheHit,
        ...(finalResult.error ? { errorCode: finalResult.error.code } : {}),
        untrustedExternalContent: finalResult.untrustedExternalContent,
        startedAtMs,
        completedAtMs,
      });

      if (safeUid) {
        this.recordTrace(safeUid, trace);
      }

      return Object.freeze({
        requestId,
        result: finalResult,
        formatted,
        trace,
      });
    };

    // 1. Validate request envelope
    transition("resolving");
    if (!request || typeof request !== "object") {
      const err = buildAgentErrorResult({
        agentId: "unknown",
        status: "failed",
        code: "invalid_input",
        userMessage: "Agent execution request must be an object.",
        retryable: false,
        latencyMs: 0,
      });
      return finish("unknown", err, "failed", 0, false);
    }

    if (!safeUid) {
      const err = buildAgentErrorResult({
        agentId: typeof request.agentId === "string" ? request.agentId.trim() || "unknown" : "unknown",
        status: "failed",
        code: "invalid_input",
        userMessage: "Agent execution request is missing a valid user scope.",
        retryable: false,
        latencyMs: 0,
      });
      return finish(err.agentId, err, "failed", 0, false);
    }

    // Enforce single-turn lock: untrusted external content cannot chain or trigger Agents.
    const executionDepth =
      typeof request.executionDepth === "number" && Number.isFinite(request.executionDepth)
        ? request.executionDepth
        : 0;
    if (request.triggeredByUntrustedContent || executionDepth > 0) {
      const targetId =
        typeof request.agentId === "string" && request.agentId.trim()
          ? redactAgentText(request.agentId.trim(), 64)
          : "unknown";
      const err = buildAgentErrorResult({
        agentId: targetId,
        status: "denied",
        code: "permission_denied",
        userMessage:
          "Recursive or untrusted-content-triggered Agent execution is not permitted.",
        retryable: false,
        latencyMs: this.nowMs() - startedAtMs,
      });
      return finish(targetId, err, "denied", 0, false);
    }

    // Enforce upstream permission gate immediately before Agent resolution.
    if (request.upstreamGateBlocked) {
      const targetId =
        typeof request.agentId === "string" && request.agentId.trim()
          ? redactAgentText(request.agentId.trim(), 64)
          : "local_gate";
      const err = buildAgentErrorResult({
        agentId: targetId,
        status: "denied",
        code: "permission_denied",
        userMessage:
          request.upstreamGateReason?.trim() ||
          "Action blocked by existing JARVIS permission gate.",
        retryable: false,
        latencyMs: this.nowMs() - startedAtMs,
      });
      return finish(targetId, err, "denied", 0, false);
    }

    // 2. Resolve Agent from controlled AgentRegistry
    const resolved = this.resolveAgent(request);
    if (!resolved.ok) {
      return finish(
        resolved.agentId,
        buildAgentErrorResult({
          agentId: resolved.agentId,
          status: resolved.status,
          code: resolved.code,
          userMessage: resolved.message,
          retryable: false,
          latencyMs: this.nowMs() - startedAtMs,
        }),
        resolved.status,
        0,
        false
      );
    }

    const agent = resolved.agent;
    const agentId = agent.metadata.id;

    if (!agent.config.enabled) {
      return finish(
        agentId,
        buildAgentErrorResult({
          agentId,
          status: "failed",
          code: "agent_disabled",
          userMessage: `Agent "${agent.metadata.name}" is currently disabled.`,
          retryable: false,
          latencyMs: this.nowMs() - startedAtMs,
        }),
        "failed",
        0,
        false
      );
    }

    // 3. Validate input parameters strictly against Agent schema
    transition("validating");
    const validation = validateAgentParameters(request.input, agent.inputSchema);
    if (!validation.ok) {
      const summary = validation.issues
        .slice(0, 3)
        .map((issue) => `${issue.path}: ${issue.code}`)
        .join("; ");
      return finish(
        agentId,
        buildAgentErrorResult({
          agentId,
          status: "failed",
          code: "invalid_input",
          userMessage: `Invalid parameters for "${agent.metadata.name}" (${summary}).`,
          retryable: false,
          latencyMs: this.nowMs() - startedAtMs,
          data: {
            issueCount: validation.issues.length,
            issues: validation.issues.map((issue) => ({
              path: issue.path,
              code: issue.code,
              message: redactAgentText(issue.message, 160),
            })),
          },
        }),
        "failed",
        0,
        false
      );
    }

    const frozenInput = deepFreezeValue(structuredCloneSafe(validation.value));

    // 4. Evaluate Agent permissions (separate from execution)
    transition("permission_check");
    const permEval = evaluateAgentPermissions(agent.permissionPolicy, {
      userConfirmed: request.userConfirmed === true,
      upstreamGateBlocked: false,
      upstreamGateReason: request.upstreamGateReason,
    });

    if (!permEval.allowed) {
      const code: AgentErrorCode = permEval.requiresConfirmation
        ? "confirmation_required"
        : "permission_denied";
      return finish(
        agentId,
        buildAgentErrorResult({
          agentId,
          status: "denied",
          code,
          userMessage: permEval.reason,
          retryable: false,
          latencyMs: this.nowMs() - startedAtMs,
          data: {
            requiresConfirmation: permEval.requiresConfirmation,
            confirmationRequiredPermissions: permEval.confirmationRequiredPermissions,
          },
        }),
        "denied",
        0,
        false
      );
    }

    // 5. Check connectivity requirement
    const isOnline =
      typeof request.isOnline === "boolean" ? request.isOnline : this.getIsOnline();
    if (agent.metadata.requiresNetwork && !isOnline) {
      return finish(
        agentId,
        buildAgentErrorResult({
          agentId,
          status: "offline",
          code: "offline",
          userMessage: `"${agent.metadata.name}" requires an internet connection.`,
          retryable: true,
          latencyMs: this.nowMs() - startedAtMs,
        }),
        "offline",
        0,
        false
      );
    }

    // 6. Check optional TTL cache (UID-isolated)
    const cacheConfig = agent.config.cache;
    const cacheEnabled =
      Boolean(this.cacheStore) &&
      Boolean(cacheConfig?.enabled) &&
      typeof cacheConfig?.ttlMs === "number" &&
      cacheConfig.ttlMs > 0 &&
      !request.skipCache;

    const cacheKey = cacheEnabled ? buildCacheKey(agentId, frozenInput) : null;
    if (cacheEnabled && this.cacheStore && cacheKey) {
      const cachedHit = this.cacheStore.get<unknown>(safeUid, agentId, cacheKey);
      if (cachedHit) {
        transition("sanitizing");
        const normalizedCached = normalizeAndValidateAgentResult(
          cachedHit.value,
          agentId,
          this.nowMs() - startedAtMs,
          {
            forceUntrusted: agent.metadata.requiresNetwork,
            cachedOverride: {
              hit: true,
              ageMs: cachedHit.ageMs,
              ttlMs: cachedHit.ttlMs,
            },
          }
        );
        if (normalizedCached.ok) {
          return finish(agentId, normalizedCached, "succeeded", 0, true);
        }
        // Drop malformed cached value and proceed with fresh execution.
        this.cacheStore.delete(safeUid, agentId, cacheKey);
      }
    }

    // 7. Enforce concurrency bound
    if (this.activeExecutions >= this.maxConcurrentExecutions) {
      return finish(
        agentId,
        buildAgentErrorResult({
          agentId,
          status: "rate_limited",
          code: "rate_limited",
          userMessage: "Too many Agent requests are running right now. Please try again shortly.",
          retryable: true,
          latencyMs: this.nowMs() - startedAtMs,
        }),
        "rate_limited",
        0,
        false
      );
    }

    // 8. Check caller abort before starting
    if (request.signal?.aborted) {
      return finish(
        agentId,
        buildAgentErrorResult({
          agentId,
          status: "failed",
          code: "execution_error",
          userMessage: "Agent execution was cancelled.",
          retryable: false,
          latencyMs: this.nowMs() - startedAtMs,
        }),
        "failed",
        0,
        false
      );
    }

    // 9. Execute with timeout, abort propagation, and bounded transient retries
    const callerTimeout =
      typeof request.timeoutMs === "number" &&
      Number.isInteger(request.timeoutMs) &&
      request.timeoutMs > 0
        ? request.timeoutMs
        : undefined;
    const effectiveTimeoutMs = Math.min(
      agent.config.timeoutMs,
      callerTimeout ?? Number.POSITIVE_INFINITY,
      MAX_ORCHESTRATOR_TIMEOUT_MS
    );
    const maxAttempts =
      1 + Math.min(Math.max(0, agent.config.maxRetries), MAX_ALLOWED_RETRIES);

    const locale =
      typeof request.locale === "string" && request.locale.trim().length > 0
        ? request.locale.trim()
        : DEFAULT_LOCALE;
    const timezone =
      typeof request.timezone === "string" && request.timezone.trim().length > 0
        ? request.timezone.trim()
        : this.getDefaultTimezone();

    this.activeExecutions += 1;
    let attempts = 0;
    let latestResult: AgentResult | null = null;

    try {
      transition("running");

      while (attempts < maxAttempts) {
        attempts += 1;
        const attemptStartMs = this.nowMs();
        const context: AgentExecutionContext = Object.freeze({
          requestId,
          uid: safeUid,
          signal: undefined as unknown as AbortSignal, // replaced below with per-attempt signal
          locale,
          timezone,
          nowMs: attemptStartMs,
          isOnline,
        });

        const attemptOutcome = await this.runSingleAttempt(
          agent,
          frozenInput,
          context,
          effectiveTimeoutMs,
          request.signal
        );

        if (attemptOutcome.kind === "caller_aborted") {
          return finish(
            agentId,
            buildAgentErrorResult({
              agentId,
              status: "failed",
              code: "execution_error",
              userMessage: "Agent execution was cancelled.",
              retryable: false,
              latencyMs: this.nowMs() - startedAtMs,
            }),
            "failed",
            attempts,
            false
          );
        }

        if (attemptOutcome.kind === "timed_out") {
          latestResult = buildAgentErrorResult({
            agentId,
            status: "timed_out",
            code: "timeout",
            userMessage: `"${agent.metadata.name}" timed out after ${effectiveTimeoutMs} ms.`,
            retryable: true,
            latencyMs: this.nowMs() - startedAtMs,
          });
        } else if (attemptOutcome.kind === "threw") {
          const safeMsg = redactAgentText(
            attemptOutcome.error instanceof Error
              ? attemptOutcome.error.message
              : "The Agent encountered an unexpected error.",
            260
          );
          const retryable = isTransientThrownError(attemptOutcome.error);
          latestResult = buildAgentErrorResult({
            agentId,
            status: "failed",
            code: "execution_error",
            userMessage: safeMsg || "The Agent encountered an unexpected error.",
            retryable,
            latencyMs: this.nowMs() - startedAtMs,
          });
        } else {
          transition("sanitizing");
          latestResult = normalizeAndValidateAgentResult(
            attemptOutcome.raw,
            agentId,
            this.nowMs() - startedAtMs,
            {
              forceUntrusted: agent.metadata.requiresNetwork,
            }
          );
        }

        const shouldRetry =
          !latestResult.ok &&
          latestResult.error?.retryable === true &&
          latestResult.error.code !== "invalid_output" &&
          latestResult.error.code !== "invalid_input" &&
          latestResult.error.code !== "permission_denied" &&
          latestResult.error.code !== "confirmation_required" &&
          attempts < maxAttempts &&
          !request.signal?.aborted;

        if (!shouldRetry) {
          break;
        }

        const delayMs = this.retryBaseDelayMs * attempts;
        const canContinue = await sleepWithAbort(delayMs, request.signal);
        if (!canContinue) {
          return finish(
            agentId,
            buildAgentErrorResult({
              agentId,
              status: "failed",
              code: "execution_error",
              userMessage: "Agent execution was cancelled.",
              retryable: false,
              latencyMs: this.nowMs() - startedAtMs,
            }),
            "failed",
            attempts,
            false
          );
        }
      }
    } finally {
      this.activeExecutions = Math.max(0, this.activeExecutions - 1);
    }

    const finalResult =
      latestResult ??
      buildAgentErrorResult({
        agentId,
        status: "failed",
        code: "execution_error",
        userMessage: "The Agent did not produce a result.",
        retryable: false,
        latencyMs: this.nowMs() - startedAtMs,
      });

    // Store successful non-error results in cache if opted in.
    if (
      finalResult.ok &&
      cacheEnabled &&
      this.cacheStore &&
      cacheKey &&
      cacheConfig &&
      cacheConfig.ttlMs > 0
    ) {
      this.cacheStore.set(safeUid, agentId, cacheKey, finalResult, cacheConfig.ttlMs);
    }

    const finalStatus: AgentOrchestratorLifecycleStatus = finalResult.ok
      ? "succeeded"
      : mapResultStatusToLifecycle(finalResult.status);

    return finish(agentId, finalResult, finalStatus, attempts, false);
  }

  private resolveAgent(
    request: AgentExecutionRequest
  ):
    | { readonly ok: true; readonly agent: AgentDefinition }
    | {
        readonly ok: false;
        readonly agentId: string;
        readonly status: AgentExecutionStatus;
        readonly code: AgentErrorCode;
        readonly message: string;
      } {
    const hasAgentId =
      typeof request.agentId === "string" && request.agentId.trim().length > 0;
    const hasCapability =
      typeof request.capability === "string" && request.capability.trim().length > 0;

    if (!hasAgentId && !hasCapability) {
      return {
        ok: false,
        agentId: "unknown",
        status: "failed",
        code: "invalid_input",
        message: "Specify either agentId or capability to run an Agent.",
      };
    }

    if (hasAgentId) {
      const requestedId = request.agentId!.trim();
      const agent = this.registry.get(requestedId);
      if (!agent) {
        return {
          ok: false,
          agentId: redactAgentText(requestedId, 64),
          status: "failed",
          code: "unknown_agent",
          message: `Agent "${redactAgentText(requestedId, 64)}" is not registered.`,
        };
      }
      return { ok: true, agent };
    }

    const capability = request.capability!.trim();
    const candidates = this.registry.findByCapability(capability, {
      enabledOnly: true,
    });
    if (candidates.length === 0) {
      const allCandidates = this.registry.findByCapability(capability);
      if (allCandidates.length > 0) {
        return {
          ok: false,
          agentId: allCandidates[0].metadata.id,
          status: "failed",
          code: "agent_disabled",
          message: `No enabled Agent is available for capability "${redactAgentText(capability, 64)}".`,
        };
      }
      return {
        ok: false,
        agentId: "unknown",
        status: "failed",
        code: "unknown_agent",
        message: `No registered Agent provides capability "${redactAgentText(capability, 64)}".`,
      };
    }
    if (candidates.length > 1) {
      return {
        ok: false,
        agentId: "unknown",
        status: "failed",
        code: "invalid_input",
        message: `Multiple enabled Agents match capability "${redactAgentText(capability, 64)}". Specify an explicit agentId.`,
      };
    }

    const resolvedAgent = this.registry.get(candidates[0].metadata.id);
    if (!resolvedAgent) {
      return {
        ok: false,
        agentId: candidates[0].metadata.id,
        status: "failed",
        code: "unknown_agent",
        message: "The resolved Agent is no longer registered.",
      };
    }
    return { ok: true, agent: resolvedAgent };
  }

  private async runSingleAttempt(
    agent: AgentDefinition,
    frozenInput: Readonly<Record<string, unknown>>,
    baseContext: AgentExecutionContext,
    timeoutMs: number,
    callerSignal?: AbortSignal
  ): Promise<
    | { readonly kind: "ok"; readonly raw: unknown }
    | { readonly kind: "timed_out" }
    | { readonly kind: "caller_aborted" }
    | { readonly kind: "threw"; readonly error: unknown }
  > {
    const controller = new AbortController();
    let timedOut = false;
    let callerAborted = false;

    const onCallerAbort = () => {
      callerAborted = true;
      controller.abort();
    };

    if (callerSignal) {
      if (callerSignal.aborted) {
        return { kind: "caller_aborted" };
      }
      callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    const attemptContext: AgentExecutionContext = Object.freeze({
      ...baseContext,
      signal: controller.signal,
    });

    try {
      const abortPromise = new Promise<never>((_, reject) => {
        controller.signal.addEventListener(
          "abort",
          () => {
            reject(
              timedOut
                ? Object.assign(new Error("Agent execution timed out."), {
                    name: "TimeoutError",
                  })
                : Object.assign(new Error("Agent execution aborted."), {
                    name: "AbortError",
                  })
            );
          },
          { once: true }
        );
      });

      const execPromise = Promise.resolve().then(() =>
        agent.execute(frozenInput, attemptContext)
      );
      // Prevent unhandled rejection if abortPromise wins the race first.
      execPromise.catch(() => {});

      const raw = await Promise.race([execPromise, abortPromise]);
      return { kind: "ok", raw };
    } catch (error) {
      if (callerAborted) return { kind: "caller_aborted" };
      if (timedOut) return { kind: "timed_out" };
      if (isAbortError(error) && callerSignal?.aborted) {
        return { kind: "caller_aborted" };
      }
      return { kind: "threw", error };
    } finally {
      clearTimeout(timer);
      if (callerSignal) {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }
  }

  private recordTrace(
    uid: string,
    trace: AgentOrchestratorExecutionTrace
  ): void {
    const existing = this.tracesByUid.get(uid) ?? [];
    this.tracesByUid.set(uid, [trace, ...existing].slice(0, MAX_TRACES_PER_UID));
  }
}

function mapResultStatusToLifecycle(
  status: AgentExecutionStatus
): AgentOrchestratorLifecycleStatus {
  switch (status) {
    case "succeeded":
    case "timed_out":
    case "denied":
    case "offline":
    case "rate_limited":
    case "failed":
      return status;
    default:
      return "failed";
  }
}

function structuredCloneSafe(
  value: Record<string, unknown>
): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

export function createAgentOrchestrator(
  options?: AgentOrchestratorOptions
): AgentOrchestrator {
  return new AgentOrchestrator(options);
}

let defaultOrchestratorInstance: AgentOrchestrator | null = null;

/**
 * Returns the shared default Orchestrator instance.
 * Lazily registers built-in default Agents (`net.web_search`) exactly once
 * with a UID-isolated in-memory TTL cache for avoiding repeated searches.
 */
export function getDefaultAgentOrchestrator(): AgentOrchestrator {
  if (!defaultOrchestratorInstance) {
    defaultOrchestratorInstance = createAgentOrchestrator({
      cacheStore: createAgentCacheStore({ maxEntries: 100 }),
    });
  }
  ensureDefaultAgentsRegistered(defaultOrchestratorInstance.registry);
  ensureLocalOfflineAgentsRegistered(defaultOrchestratorInstance.registry);
  return defaultOrchestratorInstance;
}
