/**
 * Controlled Map-based Agent Registry for the JARVIS Mobile Agent Ecosystem.
 *
 * Stores validated Agent definitions and exposes immutable descriptors so
 * external callers cannot mutate internal registry state.
 */

import type {
  AgentConfiguration,
  AgentDefinition,
  AgentPermission,
  PublicAgentDescriptor,
} from "./types";

const AGENT_ID_PATTERN = /^[a-z][a-z0-9_.-]{1,63}$/;
const MAX_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 5;

export type AgentRegistryErrorCode =
  | "invalid_definition"
  | "duplicate_id"
  | "not_found";

export class AgentRegistryError extends Error {
  readonly code: AgentRegistryErrorCode;

  constructor(code: AgentRegistryErrorCode, message: string) {
    super(message);
    this.name = "AgentRegistryError";
    this.code = code;
  }
}

interface InternalRegistryEntry {
  readonly definition: AgentDefinition;
  enabled: boolean;
}

export interface AgentListOptions {
  readonly enabledOnly?: boolean;
  readonly requiresNetwork?: boolean;
}

function freezeArray<T>(items: readonly T[]): readonly T[] {
  return Object.freeze([...items]);
}

function cloneConfig(
  config: AgentConfiguration,
  enabledOverride?: boolean
): AgentConfiguration {
  return Object.freeze({
    enabled: enabledOverride ?? config.enabled,
    timeoutMs: config.timeoutMs,
    maxRetries: config.maxRetries,
    ...(config.cache
      ? {
          cache: Object.freeze({
            enabled: config.cache.enabled,
            ttlMs: config.cache.ttlMs,
            ...(config.cache.maxEntries !== undefined
              ? { maxEntries: config.cache.maxEntries }
              : {}),
          }),
        }
      : {}),
  });
}

function buildDescriptor(entry: InternalRegistryEntry): PublicAgentDescriptor {
  const { definition, enabled } = entry;
  return Object.freeze({
    metadata: Object.freeze({
      id: definition.metadata.id,
      name: definition.metadata.name,
      version: definition.metadata.version,
      description: definition.metadata.description,
      capabilities: freezeArray(definition.metadata.capabilities),
      requiresNetwork: definition.metadata.requiresNetwork,
    }),
    permissionPolicy: Object.freeze({
      permissions: freezeArray(definition.permissionPolicy.permissions),
      requiresConfirmation: definition.permissionPolicy.requiresConfirmation,
    }),
    config: cloneConfig(definition.config, enabled),
    outputSchema: Object.freeze({
      kind: definition.outputSchema.kind,
      version: definition.outputSchema.version,
    }),
  });
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent definition field "${field}" must be a non-empty string.`
    );
  }
  return value.trim();
}

function validateDefinition(def: unknown): AgentDefinition {
  if (!def || typeof def !== "object") {
    throw new AgentRegistryError(
      "invalid_definition",
      "Agent definition must be an object."
    );
  }

  const candidate = def as Partial<AgentDefinition>;

  if (!candidate.metadata || typeof candidate.metadata !== "object") {
    throw new AgentRegistryError(
      "invalid_definition",
      "Agent definition is missing metadata."
    );
  }

  const id = assertNonEmptyString(candidate.metadata.id, "metadata.id");
  if (!AGENT_ID_PATTERN.test(id)) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent ID "${id}" is invalid. Use lowercase alphanumeric characters, ".", "_", or "-" (2–64 chars, starting with a letter).`
    );
  }

  const name = assertNonEmptyString(candidate.metadata.name, "metadata.name");
  const version = assertNonEmptyString(
    candidate.metadata.version,
    "metadata.version"
  );
  const description = assertNonEmptyString(
    candidate.metadata.description,
    "metadata.description"
  );

  if (
    !Array.isArray(candidate.metadata.capabilities) ||
    candidate.metadata.capabilities.length === 0
  ) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" must declare at least one capability.`
    );
  }
  const capabilities = Array.from(
    new Set(
      candidate.metadata.capabilities.map((cap, idx) =>
        assertNonEmptyString(cap, `metadata.capabilities[${idx}]`)
      )
    )
  );

  if (typeof candidate.metadata.requiresNetwork !== "boolean") {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" field "metadata.requiresNetwork" must be a boolean.`
    );
  }

  if (
    !candidate.permissionPolicy ||
    typeof candidate.permissionPolicy !== "object" ||
    !Array.isArray(candidate.permissionPolicy.permissions) ||
    candidate.permissionPolicy.permissions.length === 0 ||
    candidate.permissionPolicy.permissions.some(
      (p) => typeof p !== "string" || p.trim().length === 0
    ) ||
    typeof candidate.permissionPolicy.requiresConfirmation !== "boolean"
  ) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" has an invalid permissionPolicy declaration.`
    );
  }

  if (!candidate.config || typeof candidate.config !== "object") {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" is missing config.`
    );
  }
  if (typeof candidate.config.enabled !== "boolean") {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" field "config.enabled" must be a boolean.`
    );
  }
  if (
    typeof candidate.config.timeoutMs !== "number" ||
    !Number.isInteger(candidate.config.timeoutMs) ||
    candidate.config.timeoutMs < 1 ||
    candidate.config.timeoutMs > MAX_TIMEOUT_MS
  ) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" field "config.timeoutMs" must be an integer between 1 and ${MAX_TIMEOUT_MS}.`
    );
  }
  if (
    typeof candidate.config.maxRetries !== "number" ||
    !Number.isInteger(candidate.config.maxRetries) ||
    candidate.config.maxRetries < 0 ||
    candidate.config.maxRetries > MAX_RETRIES
  ) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" field "config.maxRetries" must be an integer between 0 and ${MAX_RETRIES}.`
    );
  }
  if (candidate.config.cache) {
    const { enabled, ttlMs, maxEntries } = candidate.config.cache;
    if (
      typeof enabled !== "boolean" ||
      typeof ttlMs !== "number" ||
      !Number.isInteger(ttlMs) ||
      ttlMs < 0 ||
      (maxEntries !== undefined &&
        (typeof maxEntries !== "number" ||
          !Number.isInteger(maxEntries) ||
          maxEntries < 1))
    ) {
      throw new AgentRegistryError(
        "invalid_definition",
        `Agent "${id}" has an invalid config.cache configuration.`
      );
    }
  }

  if (
    !candidate.inputSchema ||
    typeof candidate.inputSchema !== "object" ||
    candidate.inputSchema.type !== "object" ||
    candidate.inputSchema.additionalProperties !== false ||
    !candidate.inputSchema.properties ||
    typeof candidate.inputSchema.properties !== "object" ||
    Array.isArray(candidate.inputSchema.properties)
  ) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" must define an object inputSchema with additionalProperties set to false.`
    );
  }

  if (
    !candidate.outputSchema ||
    typeof candidate.outputSchema !== "object" ||
    typeof candidate.outputSchema.kind !== "string" ||
    candidate.outputSchema.kind.trim().length === 0 ||
    typeof candidate.outputSchema.version !== "number" ||
    !Number.isInteger(candidate.outputSchema.version) ||
    candidate.outputSchema.version < 1
  ) {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" has an invalid outputSchema declaration.`
    );
  }

  if (typeof candidate.execute !== "function") {
    throw new AgentRegistryError(
      "invalid_definition",
      `Agent "${id}" must provide an execute() function.`
    );
  }

  // Snapshot mutable metadata/config/policy arrays so external mutations cannot corrupt registry state.
  return Object.freeze({
    metadata: Object.freeze({
      id,
      name,
      version,
      description,
      capabilities: freezeArray(capabilities),
      requiresNetwork: candidate.metadata.requiresNetwork,
    }),
    permissionPolicy: Object.freeze({
      permissions: freezeArray(
        candidate.permissionPolicy.permissions as readonly AgentPermission[]
      ),
      requiresConfirmation: candidate.permissionPolicy.requiresConfirmation,
    }),
    config: cloneConfig(candidate.config),
    inputSchema: candidate.inputSchema,
    outputSchema: Object.freeze({
      kind: candidate.outputSchema.kind,
      version: candidate.outputSchema.version,
    }),
    execute: candidate.execute.bind(candidate),
  });
}

export class AgentRegistry {
  private readonly entries = new Map<string, InternalRegistryEntry>();

  register(definition: AgentDefinition): PublicAgentDescriptor {
    const validated = validateDefinition(definition);
    const id = validated.metadata.id;

    if (this.entries.has(id)) {
      throw new AgentRegistryError(
        "duplicate_id",
        `An Agent with ID "${id}" is already registered.`
      );
    }

    const entry: InternalRegistryEntry = {
      definition: validated,
      enabled: validated.config.enabled,
    };
    this.entries.set(id, entry);
    return buildDescriptor(entry);
  }

  unregister(agentId: string): boolean {
    if (typeof agentId !== "string") return false;
    return this.entries.delete(agentId.trim());
  }

  has(agentId: string): boolean {
    if (typeof agentId !== "string") return false;
    return this.entries.has(agentId.trim());
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * Returns a frozen wrapper around the registered Agent with the current
   * enabled state, or null if not registered.
   */
  get(agentId: string): AgentDefinition | null {
    if (typeof agentId !== "string") return null;
    const entry = this.entries.get(agentId.trim());
    if (!entry) return null;
    return Object.freeze({
      ...entry.definition,
      config: cloneConfig(entry.definition.config, entry.enabled),
    });
  }

  getDescriptor(agentId: string): PublicAgentDescriptor | null {
    if (typeof agentId !== "string") return null;
    const entry = this.entries.get(agentId.trim());
    if (!entry) return null;
    return buildDescriptor(entry);
  }

  listDescriptors(options: AgentListOptions = {}): readonly PublicAgentDescriptor[] {
    const results: PublicAgentDescriptor[] = [];
    for (const entry of this.entries.values()) {
      if (options.enabledOnly && !entry.enabled) continue;
      if (
        options.requiresNetwork !== undefined &&
        entry.definition.metadata.requiresNetwork !== options.requiresNetwork
      ) {
        continue;
      }
      results.push(buildDescriptor(entry));
    }
    return Object.freeze(results);
  }

  list(options: AgentListOptions = {}): readonly AgentDefinition[] {
    const results: AgentDefinition[] = [];
    for (const entry of this.entries.values()) {
      if (options.enabledOnly && !entry.enabled) continue;
      if (
        options.requiresNetwork !== undefined &&
        entry.definition.metadata.requiresNetwork !== options.requiresNetwork
      ) {
        continue;
      }
      results.push(
        Object.freeze({
          ...entry.definition,
          config: cloneConfig(entry.definition.config, entry.enabled),
        })
      );
    }
    return Object.freeze(results);
  }

  findByCapability(
    capability: string,
    options: AgentListOptions = {}
  ): readonly PublicAgentDescriptor[] {
    if (typeof capability !== "string" || capability.trim().length === 0) {
      return Object.freeze([]);
    }
    const target = capability.trim();
    return this.listDescriptors(options).filter((descriptor) =>
      descriptor.metadata.capabilities.includes(target)
    );
  }

  isEnabled(agentId: string): boolean {
    if (typeof agentId !== "string") return false;
    return this.entries.get(agentId.trim())?.enabled ?? false;
  }

  setEnabled(agentId: string, enabled: boolean): PublicAgentDescriptor {
    if (typeof agentId !== "string" || agentId.trim().length === 0) {
      throw new AgentRegistryError(
        "not_found",
        "Agent ID must be a non-empty string."
      );
    }
    const entry = this.entries.get(agentId.trim());
    if (!entry) {
      throw new AgentRegistryError(
        "not_found",
        `Agent "${agentId.trim()}" is not registered.`
      );
    }
    if (typeof enabled !== "boolean") {
      throw new AgentRegistryError(
        "invalid_definition",
        "enabled flag must be a boolean."
      );
    }
    entry.enabled = enabled;
    return buildDescriptor(entry);
  }

  clear(): void {
    this.entries.clear();
  }
}

export function createAgentRegistry(): AgentRegistry {
  return new AgentRegistry();
}
