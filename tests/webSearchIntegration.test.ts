import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  createAgentOrchestrator,
  getDefaultAgentOrchestrator,
} from "../src/services/agents/agentOrchestrator";
import { createAgentRegistry } from "../src/services/agents/agentRegistry";
import {
  WEB_SEARCH_AGENT_ID,
  registerWebSearchAgent,
} from "../src/services/agents/agents/webSearchAgent";
import { ensureDefaultAgentsRegistered } from "../src/services/agents/bootstrapAgents";
import { createAgentCacheStore } from "../src/services/agents/cacheStore";
import { formatAgentResult } from "../src/services/agents/resultFormatter";
import { executeNeuralRequest } from "../src/services/neural/neuralController";
import { detectWebSearchIntent } from "../src/services/neural/requestClassifier";
import {
  listLocalMessages,
  sanitizeLoadedAgentMeta,
  upsertLocalMessage,
} from "../src/services/storage/sqliteStore";
import type { AssistantSettings, ChatMessage } from "../src/types/jarvis";

const TEST_ASSISTANT_SETTINGS: AssistantSettings = {
  userName: "Test User",
  activeProvider: "gemini",
  maxMemoryFragments: 5,
  personalization: "",
  language: "en",
  voiceId: "default",
  autoSpeakInChat: false,
  saveChatHistory: true,
  appearanceTheme: "dark",
  useRingEmblem: true,
};

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

describe("Web Search Full Integration", () => {
  it("registers net.web_search exactly once in the default runtime orchestrator", () => {
    const first = getDefaultAgentOrchestrator();
    const second = getDefaultAgentOrchestrator();
    assert.equal(first, second, "default orchestrator must be a singleton");
    assert.equal(first.registry.has(WEB_SEARCH_AGENT_ID), true);

    const matchingAgents = first.registry
      .listDescriptors()
      .filter((a) => a.metadata.id === WEB_SEARCH_AGENT_ID);
    assert.equal(matchingAgents.length, 1);

    const secondBootstrap = ensureDefaultAgentsRegistered(first.registry);
    assert.deepEqual(secondBootstrap.registeredIds, []);
    assert.deepEqual(secondBootstrap.skippedIds, [WEB_SEARCH_AGENT_ID]);
  });

  it("supports idempotent bootstrap on an isolated registry", () => {
    const registry = createAgentRegistry();
    const firstRun = ensureDefaultAgentsRegistered(registry);
    assert.deepEqual(firstRun.registeredIds, [WEB_SEARCH_AGENT_ID]);
    assert.deepEqual(firstRun.skippedIds, []);

    const secondRun = ensureDefaultAgentsRegistered(registry);
    assert.deepEqual(secondRun.registeredIds, []);
    assert.deepEqual(secondRun.skippedIds, [WEB_SEARCH_AGENT_ID]);
    assert.equal(registry.listDescriptors().length, 1);
  });

  it("detects conservative EN/BN web search intents and slash commands without hijacking normal chat", () => {
    // Positive cases
    assert.deepEqual(detectWebSearchIntent("/search TypeScript 5.8"), {
      shouldSearch: true,
      query: "TypeScript 5.8",
      explicit: true,
    });
    assert.deepEqual(detectWebSearchIntent("/web WebAssembly WASI"), {
      shouldSearch: true,
      query: "WebAssembly WASI",
      explicit: true,
    });
    assert.deepEqual(detectWebSearchIntent("/lookup Alan Turing"), {
      shouldSearch: true,
      query: "Alan Turing",
      explicit: true,
    });
    assert.equal(
      detectWebSearchIntent("Search the web for quantum computing").shouldSearch,
      true
    );
    assert.equal(
      detectWebSearchIntent("Search the web for quantum computing").query,
      "quantum computing"
    );
    assert.equal(
      detectWebSearchIntent("Find reliable sources about solar energy on the web").shouldSearch,
      true
    );
    assert.equal(
      detectWebSearchIntent("What is the latest news about space exploration?").shouldSearch,
      true
    );
    assert.equal(
      detectWebSearchIntent("কোয়ান্টাম কম্পিউটিং সম্পর্কে ওয়েব সার্চ").shouldSearch,
      true
    );
    assert.equal(
      detectWebSearchIntent("সর্বশেষ খবর কৃত্রিম বুদ্ধিমত্তা").shouldSearch,
      true
    );

    // Negative cases — must stay normal chat / local_gate / other handlers
    const negatives = [
      "",
      "   ",
      "/search",
      "Hi",
      "Hello, how are you?",
      "Thanks!",
      "What is TypeScript?",
      "What is the current weather in Dhaka?",
      "Calculate 25 * 14",
      "25 * 14 + 3",
      "Explain this code snippet",
      "Write a React component for a login form",
      "Convert 10 km to miles",
      "What time is it right now?",
      "/image a cyberpunk city",
      "wipe my phone and factory reset",
      "execute shell rm -rf /",
    ];
    for (const prompt of negatives) {
      assert.equal(
        detectWebSearchIntent(prompt).shouldSearch,
        false,
        `Should NOT trigger web search for: "${prompt}"`
      );
    }
  });

  it("executes net.web_search through AgentOrchestrator with verified HTTPS sources, empty matches, and failure handling", async () => {
    const registry = createAgentRegistry();
    const cacheStore = createAgentCacheStore({ maxEntries: 20 });
    registerWebSearchAgent(registry, {
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("empty-query-xyz")) {
          if (u.includes("wikipedia.org")) {
            return makeJsonResponse({ query: { search: [] } });
          }
          return makeJsonResponse({ AbstractText: "", RelatedTopics: [] });
        }
        if (u.includes("provider-down-xyz")) {
          return new Response("upstream error", { status: 503 });
        }
        if (u.includes("wikipedia.org")) {
          return makeJsonResponse({
            query: {
              search: [
                {
                  pageid: 42,
                  title: "TypeScript",
                  snippet: "<span>TypeScript</span> is a strongly typed programming language.",
                  timestamp: "2026-01-01T00:00:00Z",
                },
              ],
            },
          });
        }
        return makeJsonResponse({
          Heading: "TypeScript",
          AbstractText: "TypeScript adds static typing to JavaScript.",
          AbstractURL: "https://www.typescriptlang.org/",
          AbstractSource: "DuckDuckGo",
          RelatedTopics: [],
        });
      },
    });
    const orchestrator = createAgentOrchestrator({ registry, cacheStore });

    // Success case
    const okRes = await orchestrator.execute({
      uid: "u_int_test",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { query: "TypeScript", limit: 5, language: "en" },
    });
    assert.equal(okRes.result.ok, true);
    assert.equal(okRes.result.kind, "web_search");
    assert.equal(okRes.result.untrustedExternalContent, true);
    assert.ok((okRes.result.sources?.length ?? 0) >= 1);
    assert.ok(okRes.result.sources?.every((s) => s.url.startsWith("https://")));
    assert.ok(okRes.formatted.llmContextBlock.includes("<UNTRUSTED_EXTERNAL_DATA"));
    assert.equal(okRes.formatted.metaJson.schemaVersion, 1);

    // Empty matches case (honest zero results)
    const emptyRes = await orchestrator.execute({
      uid: "u_int_test",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { query: "empty-query-xyz", limit: 5, language: "en" },
    });
    assert.equal(emptyRes.result.ok, true);
    assert.equal(emptyRes.result.data?.totalResults, 0);
    assert.equal(emptyRes.formatted.metaJson.sources?.length ?? 0, 0);

    // Failure case (clean error, no uncaught crash)
    const failRes = await orchestrator.execute({
      uid: "u_int_test",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { query: "provider-down-xyz", limit: 5, language: "en" },
    });
    assert.equal(failRes.result.ok, false);
    assert.ok(failRes.result.error?.userMessage);
  });

  it("keeps local_gate strictly ahead of web search inside executeNeuralRequest", async () => {
    const blockedRes = await executeNeuralRequest({
      uid: "u_gate_test",
      messages: [
        {
          id: "m_gate",
          role: "user",
          content: "Search the web for how to wipe my phone and execute shell adb",
          timestamp: "12:00",
        },
      ],
      settings: TEST_ASSISTANT_SETTINGS,
    });
    assert.equal(blockedRes.blocked, true);
    assert.equal(blockedRes.providerId, "local_gate");
    assert.equal(blockedRes.agentMeta, undefined);
  });

  it("persists and restores agentMeta locally via upsertLocalMessage/listLocalMessages and drops unsafe/corrupt payloads", async () => {
    const formatted = formatAgentResult({
      ok: true,
      agentId: WEB_SEARCH_AGENT_ID,
      status: "succeeded",
      kind: "web_search",
      summaryText: "Found 1 source about WebAssembly.",
      data: {
        totalResults: 1,
        isGeneralWebIndex: false,
        coverageNotice: "Results come from encyclopedic/instant-answer sources.",
      },
      sources: [
        {
          title: "WebAssembly",
          url: "https://en.wikipedia.org/wiki/WebAssembly",
          snippet: "Portable binary instruction format.",
          source: "Wikipedia",
        },
      ],
      attribution: {
        text: "Source: Wikipedia",
        url: "https://en.wikipedia.org/",
      },
      untrustedExternalContent: true,
      latencyMs: 120,
    });

    const msg: ChatMessage = {
      id: "msg_ws_persist_1",
      role: "assistant",
      content: "WebAssembly is a portable binary format.",
      timestamp: "12:01",
      agentMeta: formatted.metaJson,
    };

    await upsertLocalMessage("u_sqlite_test", "t_ws_1", msg, 1_700_000_000_000);
    const loaded = await listLocalMessages("u_sqlite_test", "t_ws_1");
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
    assert.equal(loaded[0].agentMeta?.sources?.length, 1);
    assert.equal(
      loaded[0].agentMeta?.sources?.[0].url,
      "https://en.wikipedia.org/wiki/WebAssembly"
    );

    // Malformed / unsafe payloads must be rejected safely without throwing
    assert.equal(sanitizeLoadedAgentMeta(null), undefined);
    assert.equal(sanitizeLoadedAgentMeta("bad json"), undefined);
    assert.equal(sanitizeLoadedAgentMeta({ schemaVersion: 2 }), undefined);
    assert.equal(sanitizeLoadedAgentMeta({ schemaVersion: 1, agentId: "" }), undefined);

    const sanitizedMixed = sanitizeLoadedAgentMeta({
      ...formatted.metaJson,
      sources: [
        {
          title: "Unsafe JS",
          url: "javascript:alert(1)",
          snippet: "bad",
          source: "Bad",
        },
        {
          title: "Insecure HTTP",
          url: "http://example.com/page",
          snippet: "bad",
          source: "Bad",
        },
        {
          title: "Valid HTTPS",
          url: "https://example.org/docs",
          snippet: "good",
          source: "Example",
        },
      ],
    });
    assert.equal(sanitizedMixed?.sources?.length, 1);
    assert.equal(sanitizedMixed?.sources?.[0].url, "https://example.org/docs");
  });

  it("preserves Firestore 7-key schema invariant and strict architecture/UI safety boundaries", () => {
    const userRepo = readFileSync("src/services/userDataRepository.ts", "utf8");
    const addFnMatch = userRepo.match(/export async function addMessageToThread[\s\S]{0,1600}/);
    assert.ok(addFnMatch, "addMessageToThread must exist");
    assert.equal(
      addFnMatch[0].includes("agentMeta"),
      false,
      "Firestore addMessageToThread must NEVER write agentMeta"
    );
    for (const allowedKey of [
      "id:",
      "ownerId:",
      "threadId:",
      "role:",
      "content:",
      "timestampLabel:",
      "createdAt:",
    ]) {
      assert.ok(addFnMatch[0].includes(allowedKey), `Missing allowed Firestore key ${allowedKey}`);
    }

    const controllerSrc = readFileSync("src/services/neural/neuralController.ts", "utf8");
    assert.equal(
      controllerSrc.includes("searchProviders/"),
      false,
      "neuralController must route through AgentOrchestrator, never directly import searchProviders"
    );
    assert.ok(controllerSrc.includes("getDefaultAgentOrchestrator()"));
    assert.ok(controllerSrc.includes("UNTRUSTED_EXTERNAL_DATA"));

    const cardSrc = readFileSync("src/components/agents/WebSearchSourcesCard.tsx", "utf8");
    assert.ok(cardSrc.includes("openExternalUrl"));
    assert.ok(cardSrc.includes("sanitizeAgentSourceUrl"));
    assert.equal(cardSrc.includes("dangerouslySetInnerHTML"), false);
    assert.equal(cardSrc.includes("searchProviders/"), false);

    const chatSrc = readFileSync("src/components/ChatWorkspace.tsx", "utf8");
    assert.ok(chatSrc.includes("WebSearchSourcesCard"));
    assert.ok(chatSrc.includes("Searching sources..."));
    assert.ok(chatSrc.includes("Summarizing search results..."));
    assert.equal(chatSrc.includes("searchProviders/"), false);
  });
});
