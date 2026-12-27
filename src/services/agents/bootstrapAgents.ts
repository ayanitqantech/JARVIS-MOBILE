/**
 * Idempotent default Agent registration bootstrapper.
 *
 * Registers ONLY the implemented Phase 3 Agent (`net.web_search`) into the
 * provided `AgentRegistry` without duplicating Orchestrator instances or
 * breaking dependency injection in tests.
 */

import type { AgentRegistry } from "./agentRegistry";
import {
  WEB_SEARCH_AGENT_ID,
  registerWebSearchAgent,
  type WebSearchAgentOptions,
} from "./agents/webSearchAgent";

export interface BootstrapDefaultAgentsOptions {
  readonly webSearch?: WebSearchAgentOptions;
}

export interface BootstrapDefaultAgentsResult {
  readonly registeredIds: readonly string[];
  readonly skippedIds: readonly string[];
}

/**
 * Registers built-in default Agents exactly once per registry instance.
 * Safe to invoke repeatedly during lazy initialization.
 */
export function ensureDefaultAgentsRegistered(
  registry: AgentRegistry,
  options: BootstrapDefaultAgentsOptions = {}
): BootstrapDefaultAgentsResult {
  const registeredIds: string[] = [];
  const skippedIds: string[] = [];

  if (!registry.has(WEB_SEARCH_AGENT_ID)) {
    registerWebSearchAgent(registry, options.webSearch);
    registeredIds.push(WEB_SEARCH_AGENT_ID);
  } else {
    skippedIds.push(WEB_SEARCH_AGENT_ID);
  }

  return Object.freeze({
    registeredIds: Object.freeze(registeredIds),
    skippedIds: Object.freeze(skippedIds),
  });
}
