import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AgentOrchestrator,
  getDefaultAgentOrchestrator,
} from "../src/services/agents/agentOrchestrator";
import { WEB_SEARCH_AGENT_ID } from "../src/services/agents/agents/webSearchAgent";
import { createAgentRegistry } from "../src/services/agents/agentRegistry";
import { ensureLocalOfflineAgentsRegistered } from "../src/services/agents/bootstrapAgents";
import { DEFAULT_SETTINGS } from "../src/constants/jarvisDefaults";
import { executeNeuralRequest } from "../src/services/neural/neuralController";
import { detectLocalOfflineAgentIntent } from "../src/services/neural/requestClassifier";
import {
  CALCULATOR_AGENT_ID,
  evaluateSafeExpression,
} from "../src/services/agents/agents/calculatorAgent";
import { CLOCK_AGENT_ID } from "../src/services/agents/agents/clockAgent";
import {
  UNIT_CONVERTER_AGENT_ID,
  convertUnitValue,
} from "../src/services/agents/agents/unitConverterAgent";
import {
  checkForAppUpdate,
  parseGithubReleaseToManifest,
  shouldAutoCheckForUpdate,
} from "../src/services/appUpdateService";
import { saveAppUpdateSettings } from "../src/services/localAccountStore";

describe("Phase 2 — App Updater Integration Hardening", () => {
  it("rejects draft and prerelease GitHub releases on the stable channel", async () => {
    await assert.rejects(
      () =>
        parseGithubReleaseToManifest({
          tag_name: "v2.0.0-rc1",
          draft: true,
          assets: [],
        }),
      /Draft releases/i
    );

    await assert.rejects(
      () =>
        parseGithubReleaseToManifest({
          tag_name: "v2.0.0-beta.1",
          prerelease: true,
          assets: [],
        }),
      /Prerelease builds/i
    );
  });

  it("enforces bounded timeout in checkForAppUpdate", async () => {
    const uid = `upd-timeout-${Date.now()}`;
    const slowFetch: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });

    await assert.rejects(
      () =>
        checkForAppUpdate(uid, {
          overrideUrl: "https://example.com/update-manifest.json",
          fetchImpl: slowFetch,
          requireSignature: false,
          timeoutMs: 30,
        }),
      (err: unknown) =>
        err instanceof Error &&
        (err.name === "AbortError" || /abort/i.test(err.message))
    );
  });

  it("respects auto-check opt-in, cooldown window, and offline state", () => {
    const uid = `upd-cooldown-${Date.now()}`;
    saveAppUpdateSettings(uid, {
      autoCheckOnLaunch: false,
      lastCheckedAtMs: null,
    });
    assert.equal(shouldAutoCheckForUpdate(uid, { isOnline: true }), false);

    saveAppUpdateSettings(uid, {
      autoCheckOnLaunch: true,
      lastCheckedAtMs: null,
    });
    assert.equal(shouldAutoCheckForUpdate(uid, { isOnline: false }), false);
    assert.equal(shouldAutoCheckForUpdate(uid, { isOnline: true }), true);

    const now = 1_700_000_000_000;
    saveAppUpdateSettings(uid, { lastCheckedAtMs: now });
    assert.equal(
      shouldAutoCheckForUpdate(uid, { isOnline: true, nowMs: now + 60_000 }),
      false
    );
    assert.equal(
      shouldAutoCheckForUpdate(uid, {
        isOnline: true,
        nowMs: now + 7 * 60 * 60 * 1000,
      }),
      true
    );
  });
});

describe("Phase 2 — Deterministic Local Offline Agents", () => {
  it("evaluates arithmetic and safe math without eval/Function", () => {
    assert.equal(evaluateSafeExpression("25 * (4 + 6)").formatted, "250");
    assert.equal(evaluateSafeExpression("-3 + 10 / 2").formatted, "2");
    assert.equal(evaluateSafeExpression("2^10").formatted, "1024");
    assert.equal(evaluateSafeExpression("sqrt(144) + abs(-6)").formatted, "18");
    assert.equal(evaluateSafeExpression("0.1 + 0.2").formatted, "0.3");
    assert.equal(evaluateSafeExpression("12 × 3 ÷ 4").formatted, "9");

    assert.throws(() => evaluateSafeExpression("10 / 0"), /Division by zero/i);
    assert.throws(() => evaluateSafeExpression("sqrt(-4)"), /negative/i);
    assert.throws(() => evaluateSafeExpression("2 ^ 5000"), /bounds/i);
    assert.throws(() => evaluateSafeExpression("process.exit(1)"), /Unsupported/i);
    assert.throws(() => evaluateSafeExpression("alert(1)"), /Unsupported/i);

    const src = fs
      .readFileSync(
        path.resolve("src/services/agents/agents/calculatorAgent.ts"),
        "utf8"
      )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    assert.equal(/\beval\s*\(/.test(src), false);
    assert.equal(/\bnew\s+Function\s*\(/.test(src), false);
  });

  it("converts SI, affine temperature, and decimal/binary data units accurately", () => {
    const kmToMi = convertUnitValue(10, "km", "miles");
    assert.ok(Math.abs(kmToMi.result - 6.2137119223733395) < 1e-9);

    const cToF = convertUnitValue(100, "C", "F");
    assert.equal(cToF.formattedResult, "212");

    const gbToGib = convertUnitValue(1, "GB", "GiB");
    assert.ok(Math.abs(gbToGib.result - 0.9313225746154785) < 1e-9);

    assert.throws(() => convertUnitValue(-300, "C", "K"), /absolute zero/i);
    assert.throws(() => convertUnitValue(5, "kg", "km"), /Cannot convert/i);
  });

  it("registers idempotently and executes all three offline agents via AgentOrchestrator", async () => {
    const registry = createAgentRegistry();
    const first = ensureLocalOfflineAgentsRegistered(registry);
    assert.deepEqual(first.registeredIds, [
      CALCULATOR_AGENT_ID,
      CLOCK_AGENT_ID,
      UNIT_CONVERTER_AGENT_ID,
    ]);
    const second = ensureLocalOfflineAgentsRegistered(registry);
    assert.deepEqual(second.registeredIds, []);
    assert.equal(second.skippedIds.length, 3);

    const orchestrator = new AgentOrchestrator({
      registry,
      nowMs: () => Date.UTC(2026, 11, 28, 12, 0, 0),
    });

    const calcRes = await orchestrator.execute({
      uid: "offline-user",
      agentId: CALCULATOR_AGENT_ID,
      input: { expression: "7 * 8" },
      isOnline: false,
    });
    assert.equal(calcRes.result.ok, true);
    assert.equal(calcRes.result.data?.formattedResult, "56");

    const clockRes = await orchestrator.execute({
      uid: "offline-user",
      agentId: CLOCK_AGENT_ID,
      input: { timezone: "Asia/Dhaka", locale: "en-US" },
      isOnline: false,
    });
    assert.equal(clockRes.result.ok, true);
    assert.equal(clockRes.result.data?.timeZone, "Asia/Dhaka");

    const badTz = await orchestrator.execute({
      uid: "offline-user",
      agentId: CLOCK_AGENT_ID,
      input: { timezone: "Not/A_Zone" },
      isOnline: false,
    });
    assert.equal(badTz.result.ok, false);

    const convRes = await orchestrator.execute({
      uid: "offline-user",
      agentId: UNIT_CONVERTER_AGENT_ID,
      input: { value: 1, from: "km", to: "m" },
      isOnline: false,
    });
    assert.equal(convRes.result.ok, true);
    assert.equal(convRes.result.data?.formattedResult, "1000");
  });

  it("registers all 4 agents in the default runtime orchestrator without duplicates and routes via executeNeuralRequest", async () => {
    const first = getDefaultAgentOrchestrator();
    const second = getDefaultAgentOrchestrator();
    assert.equal(first, second);
    const ids = first.registry.listDescriptors().map((d) => d.metadata.id);
    assert.equal(ids.includes(WEB_SEARCH_AGENT_ID), true);
    assert.equal(ids.includes(CALCULATOR_AGENT_ID), true);
    assert.equal(ids.includes(CLOCK_AGENT_ID), true);
    assert.equal(ids.includes(UNIT_CONVERTER_AGENT_ID), true);
    assert.equal(new Set(ids).size, ids.length);

    assert.equal(detectLocalOfflineAgentIntent("2 ways to learn Python"), null);
    assert.equal(detectLocalOfflineAgentIntent("factory reset my phone"), null);

    const calcOut = await executeNeuralRequest({
      uid: "runtime-offline-test",
      threadId: undefined,
      messages: [
        {
          id: "m1",
          role: "user",
          content: "25 * (4 + 6)",
          timestamp: "now",
        },
      ],
      settings: DEFAULT_SETTINGS,
      executionMode: "personal",
    });
    assert.equal(calcOut.providerId, "local_agent");
    assert.equal(calcOut.modelId, CALCULATOR_AGENT_ID);
    assert.equal(calcOut.agentResult?.data?.formattedResult, "250");

    const clockOut = await executeNeuralRequest({
      uid: "runtime-offline-test",
      threadId: undefined,
      messages: [
        {
          id: "m2",
          role: "user",
          content: "/time UTC",
          timestamp: "now",
        },
      ],
      settings: DEFAULT_SETTINGS,
      executionMode: "personal",
    });
    assert.equal(clockOut.providerId, "local_agent");
    assert.equal(clockOut.modelId, CLOCK_AGENT_ID);
    assert.equal(clockOut.agentResult?.data?.timeZone, "UTC");

    const convOut = await executeNeuralRequest({
      uid: "runtime-offline-test",
      threadId: undefined,
      messages: [
        {
          id: "m3",
          role: "user",
          content: "100 C to F",
          timestamp: "now",
        },
      ],
      settings: DEFAULT_SETTINGS,
      executionMode: "personal",
    });
    assert.equal(convOut.providerId, "local_agent");
    assert.equal(convOut.modelId, UNIT_CONVERTER_AGENT_ID);
    assert.equal(convOut.agentResult?.data?.formattedResult, "212");

    const gateOut = await executeNeuralRequest({
      uid: "runtime-offline-test",
      threadId: undefined,
      messages: [
        {
          id: "m4",
          role: "user",
          content: "factory reset my phone",
          timestamp: "now",
        },
      ],
      settings: DEFAULT_SETTINGS,
      executionMode: "personal",
    });
    assert.equal(gateOut.providerId, "local_gate");
    assert.equal(gateOut.blocked, true);
  });
});
