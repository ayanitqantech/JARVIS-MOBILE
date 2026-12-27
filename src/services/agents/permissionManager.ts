/**
 * Foundational permission evaluator for the JARVIS Mobile Agent Ecosystem.
 *
 * Keeps permission evaluation strictly separate from Agent execution.
 * - Unknown/unsupported permissions are always denied.
 * - Future non-read-only / action-based permissions ALWAYS require confirmation,
 *   even if an Agent definition sets `requiresConfirmation: false`.
 * - Respects upstream permission gates (such as existing `local_gate` blocks in
 *   `requestClassifier.ts` / `neuralController.ts`) with no bypass path.
 */

import type {
  AgentPermission,
  AgentPermissionEvaluation,
  AgentPermissionPolicy,
} from "./types";

const READ_ONLY_PERMISSIONS: ReadonlySet<AgentPermission> = new Set([
  "none",
  "network",
  "location_optional",
  "notifications_optional",
  "external_navigation",
]);

const CONFIRMATION_REQUIRED_PERMISSIONS: ReadonlySet<AgentPermission> = new Set([
  "device_action",
  "file_write",
  "financial",
  "external_communication",
  "destructive",
]);

const ALL_SUPPORTED_PERMISSIONS: ReadonlySet<string> = new Set([
  ...READ_ONLY_PERMISSIONS,
  ...CONFIRMATION_REQUIRED_PERMISSIONS,
]);

export interface EvaluatePermissionOptions {
  /** Whether the user has explicitly confirmed this specific invocation. */
  readonly userConfirmed?: boolean;
  /** Whether an existing upstream gate (e.g., `local_gate`) already blocked the request. */
  readonly upstreamGateBlocked?: boolean;
  /** Optional reason supplied by the upstream gate. */
  readonly upstreamGateReason?: string;
}

export function isSupportedAgentPermission(
  permission: string
): permission is AgentPermission {
  return ALL_SUPPORTED_PERMISSIONS.has(permission);
}

export function isConfirmationMandatoryPermission(
  permission: AgentPermission
): boolean {
  return CONFIRMATION_REQUIRED_PERMISSIONS.has(permission);
}

export function evaluateAgentPermissions(
  policy: AgentPermissionPolicy,
  options: EvaluatePermissionOptions = {}
): AgentPermissionEvaluation {
  // Never bypass an upstream security gate such as `local_gate`.
  if (options.upstreamGateBlocked) {
    return Object.freeze({
      allowed: false,
      requiresConfirmation: false,
      status: "denied",
      reason:
        options.upstreamGateReason?.trim() ||
        "Action blocked by existing JARVIS permission gate.",
      normalizedPermissions: Object.freeze([]),
      deniedPermissions: Object.freeze(["upstream_gate"]),
      confirmationRequiredPermissions: Object.freeze([]),
    });
  }

  if (
    !policy ||
    typeof policy !== "object" ||
    !Array.isArray(policy.permissions) ||
    policy.permissions.length === 0
  ) {
    return Object.freeze({
      allowed: false,
      requiresConfirmation: false,
      status: "denied",
      reason: "Invalid or empty Agent permission policy.",
      normalizedPermissions: Object.freeze([]),
      deniedPermissions: Object.freeze(["invalid_policy"]),
      confirmationRequiredPermissions: Object.freeze([]),
    });
  }

  const normalizedSet = new Set<AgentPermission>();
  const deniedPermissions: string[] = [];
  const confirmationRequired: AgentPermission[] = [];

  for (const rawPerm of policy.permissions) {
    if (typeof rawPerm !== "string" || !isSupportedAgentPermission(rawPerm)) {
      deniedPermissions.push(String(rawPerm));
      continue;
    }
    normalizedSet.add(rawPerm);
    if (CONFIRMATION_REQUIRED_PERMISSIONS.has(rawPerm)) {
      confirmationRequired.push(rawPerm);
    }
  }

  const normalizedPermissions = Object.freeze(Array.from(normalizedSet));

  if (deniedPermissions.length > 0) {
    return Object.freeze({
      allowed: false,
      requiresConfirmation: false,
      status: "denied",
      reason: `Unsupported or unknown permission(s): ${deniedPermissions.join(", ")}.`,
      normalizedPermissions,
      deniedPermissions: Object.freeze(deniedPermissions),
      confirmationRequiredPermissions: Object.freeze(confirmationRequired),
    });
  }

  const mustConfirm =
    Boolean(policy.requiresConfirmation) || confirmationRequired.length > 0;

  if (mustConfirm && !options.userConfirmed) {
    const detail =
      confirmationRequired.length > 0
        ? `Confirmation required for action permission(s): ${confirmationRequired.join(", ")}.`
        : "Explicit user confirmation is required before executing this Agent.";
    return Object.freeze({
      allowed: false,
      requiresConfirmation: true,
      status: "confirmation_required",
      reason: detail,
      normalizedPermissions,
      deniedPermissions: Object.freeze([]),
      confirmationRequiredPermissions: Object.freeze(confirmationRequired),
    });
  }

  return Object.freeze({
    allowed: true,
    requiresConfirmation: mustConfirm,
    status: "granted",
    reason: mustConfirm
      ? "Permission granted after explicit user confirmation."
      : "Read-only permission granted.",
    normalizedPermissions,
    deniedPermissions: Object.freeze([]),
    confirmationRequiredPermissions: Object.freeze(confirmationRequired),
  });
}
