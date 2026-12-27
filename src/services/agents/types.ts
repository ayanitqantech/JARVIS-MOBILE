/**
 * Core TypeScript contracts for the JARVIS Mobile Agent Ecosystem (Phase 1).
 *
 * These interfaces are strictly UI-independent and provider-independent so
 * Agents remain decoupled from React components, Firebase schemas, and
 * specific AI providers.
 */

export type AgentPermission =
  | "none"
  | "network"
  | "location_optional"
  | "notifications_optional"
  | "external_navigation"
  | "device_action"
  | "file_write"
  | "financial"
  | "external_communication"
  | "destructive";

export type AgentExecutionStatus =
  | "idle"
  | "validating"
  | "permission_check"
  | "running"
  | "succeeded"
  | "timed_out"
  | "denied"
  | "offline"
  | "rate_limited"
  | "failed";

export type AgentErrorCode =
  | "invalid_input"
  | "unknown_agent"
  | "agent_disabled"
  | "permission_denied"
  | "confirmation_required"
  | "timeout"
  | "offline"
  | "rate_limited"
  | "invalid_output"
  | "execution_error"
  | "unsupported";

export type AgentOutputKind =
  | "calculator"
  | "clock"
  | "unit_converter"
  | "weather"
  | "web_search"
  | "generic"
  | "error";

export interface AgentFieldSchemaBase {
  required?: boolean;
  description?: string;
}

export interface AgentStringFieldSchema extends AgentFieldSchemaBase {
  type: "string";
  minLength?: number;
  maxLength?: number;
  pattern?: RegExp;
  enum?: readonly string[];
}

export interface AgentNumberFieldSchema extends AgentFieldSchemaBase {
  type: "number";
  min?: number;
  max?: number;
  integer?: boolean;
  enum?: readonly number[];
}

export interface AgentBooleanFieldSchema extends AgentFieldSchemaBase {
  type: "boolean";
  enum?: readonly boolean[];
}

export interface AgentArrayFieldSchema extends AgentFieldSchemaBase {
  type: "array";
  minItems?: number;
  maxItems?: number;
  items: AgentFieldSchema;
}

export interface AgentObjectFieldSchema extends AgentFieldSchemaBase {
  type: "object";
  properties: Record<string, AgentFieldSchema>;
  additionalProperties?: false;
}

export type AgentFieldSchema =
  | AgentStringFieldSchema
  | AgentNumberFieldSchema
  | AgentBooleanFieldSchema
  | AgentArrayFieldSchema
  | AgentObjectFieldSchema;

export interface AgentInputSchema {
  type: "object";
  properties: Record<string, AgentFieldSchema>;
  additionalProperties: false;
}

export interface AgentOutputSchema {
  kind: AgentOutputKind;
  version: number;
}

export interface AgentCacheConfig {
  enabled: boolean;
  ttlMs: number;
  maxEntries?: number;
}

export interface AgentMetadata {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly capabilities: readonly string[];
  readonly requiresNetwork: boolean;
}

export interface AgentPermissionPolicy {
  readonly permissions: readonly AgentPermission[];
  readonly requiresConfirmation: boolean;
}

export interface AgentConfiguration {
  readonly enabled: boolean;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly cache?: AgentCacheConfig;
}

export interface AgentExecutionContext {
  readonly requestId: string;
  readonly uid: string;
  readonly signal: AbortSignal;
  readonly locale: string;
  readonly timezone: string;
  readonly nowMs: number;
  readonly isOnline: boolean;
}

export interface AgentError {
  readonly code: AgentErrorCode;
  readonly userMessage: string;
  readonly retryable: boolean;
  readonly statusCode?: number;
}

export interface AgentSourceItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly source: string;
  readonly publishedAt?: string;
  readonly retrievedAt?: string;
  readonly domain?: string;
  readonly providerId?: string;
  readonly isCached?: boolean;
}

export interface AgentAttribution {
  readonly text: string;
  readonly url?: string;
}

export interface AgentCacheMetadata {
  readonly hit: boolean;
  readonly ageMs: number;
  readonly ttlMs: number;
}

export interface AgentResult<TData = Record<string, unknown>> {
  readonly ok: boolean;
  readonly agentId: string;
  readonly status: AgentExecutionStatus;
  readonly kind: AgentOutputKind;
  readonly summaryText: string;
  readonly data: TData | null;
  readonly sources?: readonly AgentSourceItem[];
  readonly attribution?: AgentAttribution;
  readonly cached?: AgentCacheMetadata;
  readonly untrustedExternalContent: boolean;
  readonly latencyMs: number;
  readonly error?: AgentError;
}

export interface AgentDefinition<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TData = Record<string, unknown>,
> {
  readonly metadata: AgentMetadata;
  readonly permissionPolicy: AgentPermissionPolicy;
  readonly config: AgentConfiguration;
  readonly inputSchema: AgentInputSchema;
  readonly outputSchema: AgentOutputSchema;
  execute(
    input: Readonly<TInput>,
    context: AgentExecutionContext
  ): Promise<AgentResult<TData>>;
}

/**
 * Immutable public snapshot of a registered Agent without its executable handler.
 * Safe for discovery, diagnostics, and future catalog generation.
 */
export interface PublicAgentDescriptor {
  readonly metadata: AgentMetadata;
  readonly permissionPolicy: AgentPermissionPolicy;
  readonly config: AgentConfiguration;
  readonly outputSchema: AgentOutputSchema;
}

export interface AgentValidationIssue {
  readonly path: string;
  readonly code:
    | "invalid_root"
    | "missing_required"
    | "unknown_property"
    | "forbidden_key"
    | "invalid_type"
    | "invalid_enum"
    | "out_of_range"
    | "invalid_length"
    | "invalid_pattern"
    | "max_depth_exceeded"
    | "invalid_schema";
  readonly message: string;
}

export type AgentValidationResult<T = Record<string, unknown>> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly AgentValidationIssue[] };

export interface AgentPermissionEvaluation {
  readonly allowed: boolean;
  readonly requiresConfirmation: boolean;
  readonly status: "granted" | "confirmation_required" | "denied";
  readonly reason: string;
  readonly normalizedPermissions: readonly AgentPermission[];
  readonly deniedPermissions: readonly string[];
  readonly confirmationRequiredPermissions: readonly AgentPermission[];
}
