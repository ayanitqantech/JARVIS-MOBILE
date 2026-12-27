import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AgentRegistryError,
  createAgentRegistry,
} from "../src/services/agents/agentRegistry";
import {
  createAgentCacheStore,
  type AgentCacheBackingStore,
} from "../src/services/agents/cacheStore";
import { validateAgentParameters } from "../src/services/agents/parameterValidator";
import {
  evaluateAgentPermissions,
  isConfirmationMandatoryPermission,
  isSupportedAgentPermission,
} from "../src/services/agents/permissionManager";
import type {
  AgentDefinition,
  AgentInputSchema,
  AgentPermission,
} from "../src/services/agents/types";

function makeTestAgent(overrides: Partial<AgentDefinition> = {}): AgentDefinition {
  return {
    metadata: {
      id: "local.test_agent",
      name: "Test Agent",
      version: "1.0.0",
      description: "Sample test agent for registry verification.",
      capabilities: ["test_cap", "math"],
      requiresNetwork: false,
    },
    permissionPolicy: {
      permissions: ["none"],
      requiresConfirmation: false,
    },
    config: {
      enabled: true,
      timeoutMs: 1_000,
      maxRetries: 0,
      cache: {
        enabled: true,
        ttlMs: 60_000,
        maxEntries: 10,
      },
    },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", required: true, minLength: 1, maxLength: 100 },
      },
    },
    outputSchema: {
      kind: "generic",
      version: 1,
    },
    async execute(_input, ctx) {
      return {
        ok: true,
        agentId: "local.test_agent",
        status: "succeeded",
        kind: "generic",
        summaryText: `ok:${ctx.requestId}`,
        data: {},
        untrustedExternalContent: false,
        latencyMs: 1,
      };
    },
    ...overrides,
  };
}

describe("AgentRegistry", () => {
  it("registers, retrieves, lists, and filters agents cleanly", () => {
    const registry = createAgentRegistry();
    const localAgent = makeTestAgent();
    const netAgent = makeTestAgent({
      metadata: {
        id: "net.sample",
        name: "Network Sample",
        version: "1.0.0",
        description: "Sample network agent.",
        capabilities: ["weather"],
        requiresNetwork: true,
      },
      config: { enabled: false, timeoutMs: 5_000, maxRetries: 1 },
      permissionPolicy: { permissions: ["network"], requiresConfirmation: false },
    });

    const desc1 = registry.register(localAgent);
    registry.register(netAgent);

    assert.equal(registry.size, 2);
    assert.equal(registry.has("local.test_agent"), true);
    assert.equal(desc1.metadata.id, "local.test_agent");
    assert.equal(registry.get("local.test_agent")?.metadata.name, "Test Agent");
    assert.equal(registry.get("missing.agent"), null);
    assert.equal(registry.getDescriptor("missing.agent"), null);

    assert.equal(registry.list().length, 2);
    assert.equal(registry.listDescriptors({ enabledOnly: true }).length, 1);
    assert.equal(registry.listDescriptors({ requiresNetwork: true }).length, 1);
    assert.equal(registry.findByCapability("weather").length, 1);
    assert.equal(registry.findByCapability("unknown").length, 0);
  });

  it("rejects duplicate IDs", () => {
    const registry = createAgentRegistry();
    registry.register(makeTestAgent());

    assert.throws(
      () => registry.register(makeTestAgent()),
      (err: unknown) =>
        err instanceof AgentRegistryError && err.code === "duplicate_id"
    );
  });

  it("supports enable/disable and throws on unknown agent ID", () => {
    const registry = createAgentRegistry();
    registry.register(makeTestAgent());
    assert.equal(registry.isEnabled("local.test_agent"), true);

    const disabled = registry.setEnabled("local.test_agent", false);
    assert.equal(disabled.config.enabled, false);
    assert.equal(registry.isEnabled("local.test_agent"), false);
    assert.equal(registry.get("local.test_agent")?.config.enabled, false);

    assert.throws(
      () => registry.setEnabled("does.not.exist", true),
      (err: unknown) =>
        err instanceof AgentRegistryError && err.code === "not_found"
    );

    assert.equal(registry.unregister("local.test_agent"), true);
    assert.equal(registry.size, 0);
  });

  it("rejects invalid agent registrations", () => {
    const registry = createAgentRegistry();

    const invalidId = makeTestAgent({
      metadata: {
        id: "INVALID ID!",
        name: "Bad",
        version: "1.0.0",
        description: "Bad ID",
        capabilities: ["x"],
        requiresNetwork: false,
      },
    });
    assert.throws(() => registry.register(invalidId), AgentRegistryError);

    const badTimeout = makeTestAgent({
      config: { enabled: true, timeoutMs: 0, maxRetries: 0 },
    });
    assert.throws(() => registry.register(badTimeout), AgentRegistryError);

    const badSchema = makeTestAgent({
      inputSchema: {
        type: "object",
        additionalProperties: true as unknown as false,
        properties: {},
      },
    });
    assert.throws(() => registry.register(badSchema), AgentRegistryError);

    const missingExecute = { ...makeTestAgent(), execute: undefined } as unknown as AgentDefinition;
    assert.throws(() => registry.register(missingExecute), AgentRegistryError);
  });

  it("prevents callers from mutating internal registry state", () => {
    const registry = createAgentRegistry();
    const mutableCaps = ["math"];
    const agent = makeTestAgent({
      metadata: {
        id: "local.immutable",
        name: "Immutable",
        version: "1.0.0",
        description: "Tests snapshot immutability.",
        capabilities: mutableCaps,
        requiresNetwork: false,
      },
    });
    const descriptor = registry.register(agent);
    mutableCaps.push("injected");

    assert.deepEqual(registry.getDescriptor("local.immutable")?.metadata.capabilities, [
      "math",
    ]);
    assert.equal(Object.isFrozen(descriptor), true);
    assert.equal(Object.isFrozen(descriptor.metadata), true);
    assert.equal(Object.isFrozen(descriptor.metadata.capabilities), true);
    assert.equal(Object.isFrozen(descriptor.config), true);
  });
});

describe("parameterValidator", () => {
  const schema: AgentInputSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
      city: { type: "string", required: true, minLength: 2, maxLength: 50 },
      days: { type: "number", required: true, integer: true, min: 1, max: 14 },
      units: { type: "string", enum: ["metric", "imperial"] },
      includeHourly: { type: "boolean" },
      tags: {
        type: "array",
        maxItems: 3,
        items: { type: "string", minLength: 1, maxLength: 16 },
      },
      options: {
        type: "object",
        additionalProperties: false,
        properties: {
          precision: { type: "number", min: 0, max: 6 },
          label: { type: "string", pattern: /^[a-z0-9_-]+$/ },
        },
      },
    },
  };

  it("accepts valid nested parameters without coercion", () => {
    const res = validateAgentParameters(
      {
        city: "Dhaka",
        days: 3,
        units: "metric",
        includeHourly: true,
        tags: ["rain", "wind"],
        options: { precision: 2, label: "daily_forecast" },
      },
      schema
    );

    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.value.city, "Dhaka");
      assert.equal(res.value.days, 3);
      assert.deepEqual(res.value.tags, ["rain", "wind"]);
    }
  });

  it("rejects missing required fields and invalid types without coercion", () => {
    const missing = validateAgentParameters({ days: 2 }, schema);
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.ok(missing.issues.some((i) => i.code === "missing_required" && i.path === "city"));
    }

    const wrongType = validateAgentParameters({ city: "Dhaka", days: "3" }, schema);
    assert.equal(wrongType.ok, false);
    if (!wrongType.ok) {
      assert.ok(wrongType.issues.some((i) => i.code === "invalid_type" && i.path === "days"));
    }

    const nonFinite = validateAgentParameters({ city: "Dhaka", days: Number.NaN }, schema);
    assert.equal(nonFinite.ok, false);
  });

  it("rejects out-of-range numbers, invalid enums, patterns, and unknown properties", () => {
    const res = validateAgentParameters(
      {
        city: "X",
        days: 99,
        units: "kelvin",
        extraField: "nope",
        options: { precision: 9, label: "INVALID LABEL!", unknownNested: true },
      },
      schema
    );

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.ok(res.issues.some((i) => i.code === "invalid_length" && i.path === "city"));
      assert.ok(res.issues.some((i) => i.code === "out_of_range" && i.path === "days"));
      assert.ok(res.issues.some((i) => i.code === "invalid_enum" && i.path === "units"));
      assert.ok(res.issues.some((i) => i.code === "unknown_property" && i.path === "extraField"));
      assert.ok(
        res.issues.some((i) => i.code === "invalid_pattern" && i.path === "options.label")
      );
      assert.ok(
        res.issues.some(
          (i) => i.code === "unknown_property" && i.path === "options.unknownNested"
        )
      );
    }
  });

  it("rejects prototype-pollution keys (__proto__, constructor, prototype)", () => {
    const withProto = JSON.parse(
      '{"city":"Dhaka","days":1,"__proto__":{"polluted":true}}'
    ) as Record<string, unknown>;
    const protoRes = validateAgentParameters(withProto, schema);
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) {
      assert.ok(protoRes.issues.some((i) => i.code === "forbidden_key"));
    }

    const ctorRes = validateAgentParameters(
      { city: "Dhaka", days: 1, constructor: {} },
      schema
    );
    assert.equal(ctorRes.ok, false);
    if (!ctorRes.ok) {
      assert.ok(ctorRes.issues.some((i) => i.code === "forbidden_key"));
    }

    const nestedPrototypeRes = validateAgentParameters(
      { city: "Dhaka", days: 1, options: { prototype: {} } },
      schema
    );
    assert.equal(nestedPrototypeRes.ok, false);
    if (!nestedPrototypeRes.ok) {
      assert.ok(
        nestedPrototypeRes.issues.some(
          (i) => i.code === "forbidden_key" && i.path === "options.prototype"
        )
      );
    }
  });

  it("rejects malformed root inputs", () => {
    assert.equal(validateAgentParameters(null, schema).ok, false);
    assert.equal(validateAgentParameters([], schema).ok, false);
    assert.equal(validateAgentParameters("city=Dhaka", schema).ok, false);
    assert.equal(validateAgentParameters(new Date(), schema).ok, false);
  });
});

describe("permissionManager", () => {
  it("grants supported read-only permissions", () => {
    const evalRes = evaluateAgentPermissions({
      permissions: ["none"],
      requiresConfirmation: false,
    });
    assert.equal(evalRes.allowed, true);
    assert.equal(evalRes.requiresConfirmation, false);
    assert.equal(evalRes.status, "granted");
    assert.equal(isSupportedAgentPermission("network"), true);
    assert.equal(isSupportedAgentPermission("root_shell"), false);
  });

  it("denies unknown or unsupported permissions", () => {
    const evalRes = evaluateAgentPermissions({
      permissions: ["network", "root_shell" as AgentPermission],
      requiresConfirmation: false,
    });
    assert.equal(evalRes.allowed, false);
    assert.equal(evalRes.status, "denied");
    assert.deepEqual(evalRes.deniedPermissions, ["root_shell"]);
  });

  it("forces confirmation for non-read-only action permissions even if policy disables it", () => {
    assert.equal(isConfirmationMandatoryPermission("destructive"), true);
    const unconfirmed = evaluateAgentPermissions({
      permissions: ["destructive"],
      requiresConfirmation: false,
    });
    assert.equal(unconfirmed.allowed, false);
    assert.equal(unconfirmed.requiresConfirmation, true);
    assert.equal(unconfirmed.status, "confirmation_required");

    const confirmed = evaluateAgentPermissions(
      { permissions: ["device_action"], requiresConfirmation: false },
      { userConfirmed: true }
    );
    assert.equal(confirmed.allowed, true);
    assert.equal(confirmed.status, "granted");
  });

  it("never bypasses upstream local_gate blocks even when confirmed", () => {
    const blocked = evaluateAgentPermissions(
      { permissions: ["none"], requiresConfirmation: false },
      {
        userConfirmed: true,
        upstreamGateBlocked: true,
        upstreamGateReason: "Blocked by local_gate",
      }
    );
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.status, "denied");
    assert.equal(blocked.reason, "Blocked by local_gate");
  });
});

describe("AgentCacheStore", () => {
  it("stores, returns, expires by TTL, and supports explicit invalidation", () => {
    let now = 10_000;
    const cache = createAgentCacheStore({ nowMs: () => now });

    assert.equal(cache.set("uid_1", "net.weather", "dhaka", { tempC: 29 }, 5_000), true);
    const hit = cache.get<{ tempC: number }>("uid_1", "net.weather", "dhaka");
    assert.ok(hit);
    assert.equal(hit.value.tempC, 29);
    assert.equal(hit.ageMs, 0);

    // Advance past TTL -> expired
    now += 5_001;
    assert.equal(cache.get("uid_1", "net.weather", "dhaka"), null);

    // Explicit invalidation
    cache.set("uid_1", "net.weather", "chattogram", { tempC: 30 }, 10_000);
    assert.equal(cache.delete("uid_1", "net.weather", "chattogram"), true);
    assert.equal(cache.get("uid_1", "net.weather", "chattogram"), null);

    cache.set("uid_1", "net.weather", "a", 1, 10_000);
    cache.set("uid_1", "net.web_search", "b", 2, 10_000);
    assert.equal(cache.invalidateAgent("uid_1", "net.weather"), 1);
    assert.equal(cache.get("uid_1", "net.weather", "a"), null);
    assert.equal(cache.get<number>("uid_1", "net.web_search", "b")?.value, 2);
  });

  it("isolates cache entries strictly between different users (including delimiter chars)", () => {
    const cache = createAgentCacheStore();
    cache.set("user:a", "net.weather", "b:c", { owner: "user:a" }, 60_000);
    cache.set("user", "a:net.weather", "b:c", { owner: "user" }, 60_000);

    assert.equal(
      cache.get<{ owner: string }>("user:a", "net.weather", "b:c")?.value.owner,
      "user:a"
    );
    assert.equal(cache.get("user_2", "net.weather", "b:c"), null);
    assert.equal(cache.invalidateUser("user:a"), 1);
    assert.equal(
      cache.get<{ owner: string }>("user", "a:net.weather", "b:c")?.value.owner,
      "user"
    );
  });

  it("refuses to store secret-like keys or values", () => {
    const cache = createAgentCacheStore();
    assert.equal(cache.set("uid_1", "net.weather", "api_key", "abc", 60_000), false);
    assert.equal(
      cache.set("uid_1", "net.weather", "city", "Bearer abcdefghijklmnop", 60_000),
      false
    );
    assert.equal(
      cache.set("uid_1", "net.weather", "city", "AIzaSyFAKEKEY1234567890", 60_000),
      false
    );
    assert.equal(cache.size, 0);
  });

  it("handles corrupted backing store entries safely without throwing", () => {
    const backingMap = new Map<string, string>();
    const backingStore: AgentCacheBackingStore = {
      get: (k) => backingMap.get(k) ?? null,
      set: (k, v) => {
        backingMap.set(k, v);
      },
      delete: (k) => {
        backingMap.delete(k);
      },
      clear: () => {
        backingMap.clear();
      },
    };
    const cache = createAgentCacheStore({ backingStore });
    backingMap.set("5:uid_1|11:net.weather|5:dhaka", "{not-valid-json");

    assert.equal(cache.get("uid_1", "net.weather", "dhaka"), null);
    assert.equal(backingMap.has("5:uid_1|11:net.weather|5:dhaka"), false);
  });
});
