import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { getDefaultAgentOrchestrator } from "../src/services/agents/agentOrchestrator";
import { WEB_SEARCH_AGENT_ID } from "../src/services/agents/agents/webSearchAgent";
import { executeNeuralRequest } from "../src/services/neural/neuralController";
import { detectWebSearchIntent } from "../src/services/neural/requestClassifier";
import type { NeuralAgentStatusUpdate } from "../src/services/neural/types";
import {
  listLocalMessages,
  upsertLocalMessage,
} from "../src/services/storage/sqliteStore";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import { setManagedConfigOverridesForTests } from "../src/services/managed/managedConfig";
import { resetManagedPoolHealthForTests } from "../src/services/managed/managedAiService";
import { setUniversalFetchForTests } from "../src/services/providers/universalHttp";
import {
  ensureUniversalProvidersInitialized,
  saveProviderKeySlot,
} from "../src/services/providers/universalProviderService";
import { wipeUidAccountData } from "../src/services/localAccountStore";
import type { AssistantSettings, ChatMessage } from "../src/types/jarvis";

const TEST_SETTINGS: AssistantSettings = {
  userName: "Toggle Tester",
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

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  setUniversalFetchForTests(null);
  setApiClientFetchForTests(null);
  setApiClientTokenProviderForTests(null);
  resetManagedPoolHealthForTests();
  setManagedConfigOverridesForTests({
    providers: null,
    limits: null,
    workerUrl: undefined,
  });
});

function makeUserHistory(id: string, content: string): ChatMessage[] {
  return [
    {
      id,
      role: "user",
      content,
      timestamp: "12:00",
    },
  ];
}

function makeWikiSuccessResponse(title: string, snippet: string): Response {
  return new Response(
    JSON.stringify({
      query: {
        search: [
          {
            pageid: 101,
            title,
            snippet,
            timestamp: "2026-01-01T00:00:00Z",
          },
        ],
      },
    }),
    {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    }
  );
}

function makeDdgEmptyResponse(): Response {
  return new Response(
    JSON.stringify({ AbstractText: "", RelatedTopics: [] }),
    {
      status: 202,
      headers: { "content-type": "application/x-javascript" },
    }
  );
}

describe("Web Search Toggle Button Integration", () => {
  it("keeps toggle OFF as normal Chat with zero web search executions for bare questions", async () => {
    const prompt = "What is TypeScript?";
    assert.equal(detectWebSearchIntent(prompt).shouldSearch, false);

    let searchFetchCount = 0;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org") || url.includes("duckduckgo.com")) {
        searchFetchCount += 1;
      }
      throw new Error("Unexpected network call");
    };

    const statuses: NeuralAgentStatusUpdate[] = [];
    // No BYOK key configured in test env -> throws normal provider error (NOT web search)
    await assert.rejects(() =>
      executeNeuralRequest({
        uid: "u_toggle_off",
        messages: makeUserHistory("m_off", prompt),
        settings: TEST_SETTINGS,
        executionMode: "personal",
        forceWebSearch: false,
        onAgentStatus: (s) => statuses.push(s),
      })
    );

    assert.equal(searchFetchCount, 0, "Toggle OFF must never trigger web search for bare questions");
    assert.equal(statuses.length, 0);
  });

  it("executes Web Search when toggle is ON even if automatic intent does not match", async () => {
    const prompt = "TypeScript toggle manual query alpha";
    assert.equal(detectWebSearchIntent(prompt).shouldSearch, false);

    let wikiCalls = 0;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org")) {
        wikiCalls += 1;
        return makeWikiSuccessResponse(
          "TypeScript",
          "TypeScript is a strongly typed programming language."
        );
      }
      if (url.includes("duckduckgo.com")) {
        return makeDdgEmptyResponse();
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const statuses: NeuralAgentStatusUpdate[] = [];
    const res = await executeNeuralRequest({
      uid: "u_toggle_on_bare",
      messages: makeUserHistory("m_on_bare", prompt),
      settings: TEST_SETTINGS,
      executionMode: "personal",
      forceWebSearch: true,
      onAgentStatus: (s) => statuses.push(s),
    });

    assert.equal(wikiCalls, 1);
    assert.equal(statuses[0]?.state, "searching");
    assert.equal(statuses[0]?.agentId, WEB_SEARCH_AGENT_ID);
    assert.equal(statuses[1]?.state, "summarizing");
    assert.equal(statuses[statuses.length - 1]?.state, "done");
    // No BYOK key in test env -> graceful direct search fallback with verified agentMeta
    assert.equal(res.providerId, "local_agent");
    assert.equal(res.agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
    assert.equal(res.agentMeta?.ok, true);
    assert.ok((res.agentMeta?.sources?.length ?? 0) >= 1);
    assert.ok(res.agentMeta?.sources?.every((s) => s.url.startsWith("https://")));

    // Verify local persistence round-trip preserves toggle-triggered source card metadata
    await upsertLocalMessage("u_toggle_on_bare", "t_toggle_1", {
      id: "msg_toggle_reply",
      role: "assistant",
      content: res.reply,
      timestamp: "12:01",
      agentMeta: res.agentMeta,
    });
    const restored = await listLocalMessages("u_toggle_on_bare", "t_toggle_1");
    assert.equal(restored.length, 1);
    assert.equal(restored[0].agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
    assert.equal(restored[0].agentMeta?.sources?.length, res.agentMeta?.sources?.length);
  });

  it("executes exactly ONE search when toggle ON and automatic search intent both match", async () => {
    const prompt = "Search the web for quantum toggle dedup beta";
    assert.equal(detectWebSearchIntent(prompt).shouldSearch, true);

    const beforeTraceCount = getDefaultAgentOrchestrator().getTraces("u_toggle_dedup").length;
    let wikiCalls = 0;
    let seenQuery = "";

    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org")) {
        wikiCalls += 1;
        seenQuery = new URL(url).searchParams.get("srsearch") || "";
        return makeWikiSuccessResponse(
          "Quantum computing",
          "Quantum computing uses quantum mechanics for computation."
        );
      }
      if (url.includes("duckduckgo.com")) {
        return makeDdgEmptyResponse();
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const res = await executeNeuralRequest({
      uid: "u_toggle_dedup",
      messages: makeUserHistory("m_dedup", prompt),
      settings: TEST_SETTINGS,
      executionMode: "personal",
      forceWebSearch: true,
    });

    const afterTraceCount = getDefaultAgentOrchestrator().getTraces("u_toggle_dedup").length;
    assert.equal(wikiCalls, 1, "Must execute search provider exactly once");
    assert.equal(
      afterTraceCount - beforeTraceCount,
      1,
      "Orchestrator must record exactly one execution trace"
    );
    assert.equal(seenQuery, "quantum toggle dedup beta");
    assert.equal(res.agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
  });

  it("respects local_gate, empty results, provider failure, and abort when toggle is ON", async () => {
    let searchFetchCount = 0;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org") || url.includes("duckduckgo.com")) {
        searchFetchCount += 1;
      }
      if (url.includes("toggle-fail-xyz")) {
        return new Response("upstream error", { status: 503 });
      }
      if (url.includes("toggle-empty-xyz")) {
        if (url.includes("wikipedia.org")) {
          return new Response(JSON.stringify({ query: { search: [] } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return makeDdgEmptyResponse();
      }
      return makeDdgEmptyResponse();
    };

    // Restricted command blocked BEFORE search runs
    const blocked = await executeNeuralRequest({
      uid: "u_toggle_edge",
      messages: makeUserHistory("m_blk", "wipe my phone and factory reset"),
      settings: TEST_SETTINGS,
      forceWebSearch: true,
    });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.providerId, "local_gate");
    assert.equal(searchFetchCount, 0);

    // Empty matches -> honest zero-match reply, no LLM invoked
    const empty = await executeNeuralRequest({
      uid: "u_toggle_edge",
      messages: makeUserHistory("m_empty", "toggle-empty-xyz"),
      settings: TEST_SETTINGS,
      forceWebSearch: true,
    });
    assert.equal(empty.providerId, "local_agent");
    assert.equal(empty.agentMeta?.ok, true);
    assert.equal(empty.agentMeta?.sources?.length ?? 0, 0);

    // Provider failure -> honest error reply, no uncaught crash
    const failed = await executeNeuralRequest({
      uid: "u_toggle_edge",
      messages: makeUserHistory("m_fail", "toggle-fail-xyz"),
      settings: TEST_SETTINGS,
      forceWebSearch: true,
    });
    assert.equal(failed.providerId, "local_agent");
    assert.equal(failed.agentMeta?.ok, false);

    // Caller abort -> throws AbortError
    const controller = new AbortController();
    globalThis.fetch = async () => {
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    };
    await assert.rejects(
      () =>
        executeNeuralRequest({
          uid: "u_toggle_edge",
          messages: makeUserHistory("m_abort", "toggle-abort-xyz"),
          settings: TEST_SETTINGS,
          forceWebSearch: true,
          signal: controller.signal,
        }),
      (err: unknown) => err instanceof DOMException && err.name === "AbortError"
    );
  });

  it("preserves Managed AI isolation when toggle triggers synthesis", async () => {
    let managedChatCalls = 0;
    let sawUntrustedFence = false;
    setManagedConfigOverridesForTests({
      workerUrl: undefined,
      providers: [
        {
          providerId: "groq",
          protocol: "openai_chat",
          baseUrl: "https://api.groq.com/openai/v1",
          enabled: true,
          priority: 1,
          capabilities: { chat: true },
          keySlots: [
            {
              slotId: "slot_1",
              priority: 1,
              rawOrObfuscatedKey: "fake_managed_toggle_key_1234",
              enabled: true,
            },
          ],
        },
      ],
      limits: { cooldownMs: 0 },
    });
    setUniversalFetchForTests(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "llama-3.3-70b-versatile" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      managedChatCalls += 1;
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      if (bodyStr.includes("UNTRUSTED_EXTERNAL_DATA")) {
        sawUntrustedFence = true;
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Managed AI synthesized answer." } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org")) {
        return makeWikiSuccessResponse("Mars", "Mars is the fourth planet from the Sun.");
      }
      if (url.includes("duckduckgo.com")) {
        return makeDdgEmptyResponse();
      }
      throw new Error(`Unexpected global fetch: ${url}`);
    };

    const res = await executeNeuralRequest({
      uid: "u_toggle_managed",
      messages: makeUserHistory("m_mgd", "Mars planet toggle gamma"),
      settings: TEST_SETTINGS,
      executionMode: "managed",
      forceWebSearch: true,
    });

    assert.equal(managedChatCalls, 1);
    assert.equal(sawUntrustedFence, true);
    assert.equal(res.executionMode, "managed");
    assert.equal(res.providerId, "jarvis_managed");
    assert.equal(res.modelId, "");
    assert.equal(res.reply, "Managed AI synthesized answer.");
    assert.equal(res.agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
    assert.ok((res.agentMeta?.sources?.length ?? 0) >= 1);
  });

  it("synthesizes via Personal BYOK when a valid active API key is configured", async () => {
    const byokUid = "u_toggle_byok_ok";
    wipeUidAccountData(byokUid);
    await ensureUniversalProvidersInitialized(byokUid);
    await saveProviderKeySlot(byokUid, "groq", {
      slotId: "primary",
      apiKey: "gsk_personal_byok_toggle_valid_1234",
      makePrimary: true,
    });

    let byokChatCalls = 0;
    let sawPersonalKey = false;
    let sawUntrustedFence = false;
    setUniversalFetchForTests(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "llama-3.3-70b-versatile" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      byokChatCalls += 1;
      const authHeader =
        init?.headers instanceof Headers
          ? init.headers.get("authorization") || ""
          : String((init?.headers as Record<string, string> | undefined)?.Authorization || "");
      if (authHeader.includes("gsk_personal_byok_toggle_valid_1234")) {
        sawPersonalKey = true;
      }
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      if (bodyStr.includes("UNTRUSTED_EXTERNAL_DATA")) {
        sawUntrustedFence = true;
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Personal BYOK synthesized answer." } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org")) {
        return makeWikiSuccessResponse(
          "Python",
          "Python is a high-level programming language."
        );
      }
      if (url.includes("duckduckgo.com")) {
        return makeDdgEmptyResponse();
      }
      throw new Error(`Unexpected global fetch: ${url}`);
    };

    try {
      const res = await executeNeuralRequest({
        uid: byokUid,
        messages: makeUserHistory("m_byok_ok", "Python toggle synthesis delta"),
        settings: { ...TEST_SETTINGS, activeProvider: "groq" },
        executionMode: "personal",
        forceWebSearch: true,
        overrideProviderInstanceId: "groq",
      });

      assert.equal(byokChatCalls, 1);
      assert.equal(sawPersonalKey, true);
      assert.equal(sawUntrustedFence, true);
      assert.equal(res.executionMode, "personal");
      assert.equal(res.providerId, "groq");
      assert.equal(res.reply, "Personal BYOK synthesized answer.");
      assert.equal(res.agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
      assert.ok((res.agentMeta?.sources?.length ?? 0) >= 1);
    } finally {
      wipeUidAccountData(byokUid);
    }
  });

  it("never falls back from failing Managed AI to a configured Personal BYOK key", async () => {
    const uid = "u_toggle_mgd_no_fb";
    wipeUidAccountData(uid);
    const personalKey = "gsk_personal_must_never_be_used_9999";
    await ensureUniversalProvidersInitialized(uid);
    await saveProviderKeySlot(uid, "groq", {
      slotId: "primary",
      apiKey: personalKey,
      makePrimary: true,
    });

    setManagedConfigOverridesForTests({
      workerUrl: undefined,
      providers: [
        {
          providerId: "groq",
          protocol: "openai_chat",
          baseUrl: "https://api.groq.com/openai/v1",
          enabled: true,
          priority: 1,
          capabilities: { chat: true },
          keySlots: [
            {
              slotId: "slot_1",
              priority: 1,
              rawOrObfuscatedKey: "fake_managed_failing_key_0001",
              enabled: true,
            },
          ],
        },
      ],
      limits: { cooldownMs: 0 },
    });

    let managedAttempts = 0;
    let personalKeyUsed = false;
    setUniversalFetchForTests(async (input, init) => {
      const url = String(input);
      const authHeader =
        init?.headers instanceof Headers
          ? init.headers.get("authorization") || ""
          : String((init?.headers as Record<string, string> | undefined)?.Authorization || "");
      if (authHeader.includes(personalKey)) {
        personalKeyUsed = true;
      }
      if (url.endsWith("/models")) {
        return new Response(
          JSON.stringify({ data: [{ id: "llama-3.3-70b-versatile" }] }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      managedAttempts += 1;
      return new Response("managed outage", { status: 500 });
    });

    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org")) {
        return makeWikiSuccessResponse(
          "Saturn",
          "Saturn is the sixth planet from the Sun."
        );
      }
      if (url.includes("duckduckgo.com")) {
        return makeDdgEmptyResponse();
      }
      throw new Error(`Unexpected global fetch: ${url}`);
    };

    try {
      const res = await executeNeuralRequest({
        uid,
        messages: makeUserHistory("m_mgd_fail", "Saturn toggle isolation epsilon"),
        settings: { ...TEST_SETTINGS, activeProvider: "groq" },
        executionMode: "managed",
        forceWebSearch: true,
      });

      assert.ok(managedAttempts >= 1);
      assert.equal(personalKeyUsed, false, "Managed AI failure must NEVER touch Personal BYOK key");
      assert.equal(res.executionMode, "managed");
      assert.equal(res.providerId, "local_agent");
      assert.equal(res.fallbackUsed, true);
      assert.equal(res.agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
      assert.ok((res.agentMeta?.sources?.length ?? 0) >= 1);
    } finally {
      wipeUidAccountData(uid);
    }
  });

  it("verifies accessible toggle UI controls, thread/New Chat resets, 48dp targets, and Firestore schema invariance", () => {
    const chatSrc = readFileSync("src/components/ChatWorkspace.tsx", "utf8").replace(/\r\n/g, "\n");
    const appSrc = readFileSync("src/App.tsx", "utf8").replace(/\r\n/g, "\n");
    assert.ok(chatSrc.includes("webSearchMode"));
    assert.ok(chatSrc.includes("setWebSearchMode(false)"));
    assert.ok(chatSrc.includes("forceWebSearch: currentForceWebSearch"));
    assert.ok(chatSrc.includes("aria-pressed={webSearchMode}"));
    assert.ok(chatSrc.includes("Enable web search for next message"));
    assert.ok(chatSrc.includes("Disable web search for next message"));
    assert.ok(chatSrc.includes('<Globe className="h-3.5 w-3.5" aria-hidden="true" />'));
    assert.ok(chatSrc.includes("min-h-[48px] min-w-[48px]"));
    assert.ok(chatSrc.includes("Search the web..."));
    // Reset on thread switch, conversation replacement, and New Chat
    assert.ok(chatSrc.includes("}, [activeThreadId, firstMessageId]);"));
    assert.ok(chatSrc.includes("setWebSearchMode(false);\n              onNewChat();"));
    assert.ok(appSrc.includes("activeThreadId={activeThreadId}"));
    assert.ok(appSrc.includes("const freshId = createDraftId();"));
    assert.equal(chatSrc.includes("searchProviders/"), false);

    const userRepo = readFileSync("src/services/userDataRepository.ts", "utf8");
    const addFn = userRepo.match(/export async function addMessageToThread[\s\S]{0,1600}/);
    assert.ok(addFn);
    assert.equal(addFn[0].includes("agentMeta"), false);
    assert.equal(addFn[0].includes("forceWebSearch"), false);
  });
});
