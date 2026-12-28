/**
 * Idempotent default Agent registration bootstrapper.
 *
 * Registers ONLY the implemented Phase 3 Agent (`net.web_search`) into the
 * provided `AgentRegistry` without duplicating Orchestrator instances or
 * breaking dependency injection in tests.
 */

import type { AgentRegistry } from "./agentRegistry";
import {
  CALCULATOR_AGENT_ID,
  registerCalculatorAgent,
} from "./agents/calculatorAgent";
import { CLOCK_AGENT_ID, registerClockAgent } from "./agents/clockAgent";
import {
  UNIT_CONVERTER_AGENT_ID,
  registerUnitConverterAgent,
} from "./agents/unitConverterAgent";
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

/**
 * Registers zero-network, deterministic local offline Agents (`local.calculator`,
 * `local.clock`, `local.unit_converter`) exactly once per registry instance.
 */
export function ensureLocalOfflineAgentsRegistered(
  registry: AgentRegistry
): BootstrapDefaultAgentsResult {
  const registeredIds: string[] = [];
  const skippedIds: string[] = [];

  const entries: ReadonlyArray<[string, (reg: AgentRegistry) => void]> = [
    [CALCULATOR_AGENT_ID, registerCalculatorAgent],
    [CLOCK_AGENT_ID, registerClockAgent],
    [UNIT_CONVERTER_AGENT_ID, registerUnitConverterAgent],
  ];

  for (const [id, registerFn] of entries) {
    if (!registry.has(id)) {
      registerFn(registry);
      registeredIds.push(id);
    } else {
      skippedIds.push(id);
    }
  }

  return Object.freeze({
    registeredIds: Object.freeze(registeredIds),
    skippedIds: Object.freeze(skippedIds),
  });
}
