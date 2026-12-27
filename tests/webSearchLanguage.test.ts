import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { DEFAULT_SETTINGS } from "../src/constants/jarvisDefaults";
import { createAgentOrchestrator } from "../src/services/agents/agentOrchestrator";
import { createAgentRegistry } from "../src/services/agents/agentRegistry";
import {
  WEB_SEARCH_AGENT_ID,
  registerWebSearchAgent,
  type WebSearchResultData,
} from "../src/services/agents/agents/webSearchAgent";
import { createAgentCacheStore } from "../src/services/agents/cacheStore";
import {
  normalizeLanguageCode,
  resolveSearchLanguage,
} from "../src/services/agents/searchProviders/httpHelpers";
import { executeNeuralRequest } from "../src/services/neural/neuralController";
import type { AssistantLanguage } from "../src/types/jarvis";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeWikiResponse(title = "Test Page"): Response {
  return new Response(
    JSON.stringify({
      query: {
        search: [
          {
            pageid: 1,
            title,
            snippet: "Verified snippet.",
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

function makeDdgEmpty(): Response {
  return new Response(JSON.stringify({ AbstractText: "", RelatedTopics: [] }), {
    status: 202,
    headers: { "content-type": "application/x-javascript" },
  });
}

describe("Web Search Language Normalization & Schema Regression", () => {
  it("normalizes standard, extended BCP-47, bilingual, empty, malformed, and unsupported locales safely", () => {
    assert.equal(normalizeLanguageCode("en"), "en");
    assert.equal(normalizeLanguageCode("bn"), "bn");
    assert.equal(normalizeLanguageCode("bn-BD"), "bn");
    assert.equal(normalizeLanguageCode("en-US"), "en");
    assert.equal(normalizeLanguageCode("bn-BD-u-nu-latn"), "bn");
    assert.equal(normalizeLanguageCode("en_US"), "en");
    assert.equal(normalizeLanguageCode("bn_BD"), "bn");
    assert.equal(normalizeLanguageCode(undefined), "en");
    assert.equal(normalizeLanguageCode(""), "en");
    assert.equal(normalizeLanguageCode("   "), "en");
    assert.equal(normalizeLanguageCode("bilingual"), "en");
    assert.equal(normalizeLanguageCode("not-a-valid!!locale"), "en");
    assert.equal(normalizeLanguageCode("123-456"), "en");
    assert.equal(normalizeLanguageCode("../../etc/passwd"), "en");
    assert.equal(normalizeLanguageCode("zz-ZZ"), "en");

    // Bilingual resolves by query script
    assert.equal(resolveSearchLanguage("bilingual", "quantum computing"), "en");
    assert.equal(resolveSearchLanguage("bilingual", "কোয়ান্টাম কম্পিউটিং"), "bn");
    assert.equal(resolveSearchLanguage("bn-BD-u-nu-latn", "hello"), "bn");
    assert.equal(resolveSearchLanguage("en-US", "hello"), "en");
    assert.equal(resolveSearchLanguage("", "hello"), "en");
    assert.equal(resolveSearchLanguage(undefined, "hello"), "en");
    assert.equal(resolveSearchLanguage("!!bad!!", "hello"), "en");
    assert.equal(resolveSearchLanguage("xx-UNSUPPORTED", "hello"), "en");
  });

  it("executes net.web_search through AgentOrchestrator for all language variants without invalid_pattern", async () => {
    const cases: Array<{
      label: string;
      query: string;
      hasLanguage: boolean;
      language?: string;
      expectedLang: string;
      expectedWikiHost: string;
    }> = [
      { label: "en", query: "TypeScript", hasLanguage: true, language: "en", expectedLang: "en", expectedWikiHost: "en.wikipedia.org" },
      { label: "bn", query: "বাংলাদেশ", hasLanguage: true, language: "bn", expectedLang: "bn", expectedWikiHost: "bn.wikipedia.org" },
      { label: "bn-BD", query: "ঢাকা", hasLanguage: true, language: "bn-BD", expectedLang: "bn", expectedWikiHost: "bn.wikipedia.org" },
      { label: "en-US", query: "Node.js", hasLanguage: true, language: "en-US", expectedLang: "en", expectedWikiHost: "en.wikipedia.org" },
      { label: "bn-BD-u-nu-latn", query: "কলকাতা", hasLanguage: true, language: "bn-BD-u-nu-latn", expectedLang: "bn", expectedWikiHost: "bn.wikipedia.org" },
      { label: "bilingual (EN query)", query: "WebAssembly", hasLanguage: true, language: "bilingual", expectedLang: "en", expectedWikiHost: "en.wikipedia.org" },
      { label: "bilingual (BN query)", query: "কোয়ান্টাম কম্পিউটিং", hasLanguage: true, language: "bilingual", expectedLang: "bn", expectedWikiHost: "bn.wikipedia.org" },
      { label: "missing language", query: "Rust", hasLanguage: false, expectedLang: "en", expectedWikiHost: "en.wikipedia.org" },
      { label: "unsupported locale", query: "Swift", hasLanguage: true, language: "xx-ZZ-u-ca-foo", expectedLang: "en", expectedWikiHost: "en.wikipedia.org" },
    ];

    for (const tc of cases) {
      let seenWikiHost = "";
      const registry = createAgentRegistry();
      const cacheStore = createAgentCacheStore({ maxEntries: 10 });
      registerWebSearchAgent(registry, {
        fetchImpl: async (url) => {
          const parsed = new URL(String(url));
          if (parsed.hostname.endsWith("wikipedia.org")) {
            seenWikiHost = parsed.hostname;
            return makeWikiResponse(tc.query);
          }
          return makeDdgEmpty();
        },
      });
      const orchestrator = createAgentOrchestrator({ registry, cacheStore });

      const input: Record<string, unknown> = { query: tc.query, limit: 3 };
      if (tc.hasLanguage) input.language = tc.language;

      const res = await orchestrator.execute({
        uid: "u_lang_case",
        agentId: WEB_SEARCH_AGENT_ID,
        input,
      });

      assert.equal(res.result.ok, true, `Expected success for case "${tc.label}", got: ${res.result.error?.userMessage}`);
      const data = res.result.data as WebSearchResultData;
      assert.equal(data.language, tc.expectedLang, `Unexpected normalized language for "${tc.label}"`);
      assert.equal(seenWikiHost, tc.expectedWikiHost, `Unexpected Wikipedia host for "${tc.label}"`);
    }
  });

  it("does not weaken validation for injection syntax or unrelated parameters", async () => {
    const registry = createAgentRegistry();
    registerWebSearchAgent(registry, {
      fetchImpl: async () => makeWikiResponse(),
    });
    const orchestrator = createAgentOrchestrator({ registry });

    const injectedLang = await orchestrator.execute({
      uid: "u_lang_strict",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { query: "test", language: "en;evil=1" },
    });
    assert.equal(injectedLang.result.ok, false);
    assert.equal(injectedLang.result.error?.code, "invalid_input");

    const missingQuery = await orchestrator.execute({
      uid: "u_lang_strict",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { language: "en" },
    });
    assert.equal(missingQuery.result.ok, false);
    assert.equal(missingQuery.result.error?.code, "invalid_input");

    const badLimit = await orchestrator.execute({
      uid: "u_lang_strict",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { query: "test", limit: 99 },
    });
    assert.equal(badLimit.result.ok, false);
    assert.equal(badLimit.result.error?.code, "invalid_input");

    const extraKey = await orchestrator.execute({
      uid: "u_lang_strict",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { query: "test", unknownField: true },
    });
    assert.equal(extraKey.result.ok, false);
    assert.equal(extraKey.result.error?.code, "invalid_input");

    const numericLanguage = await orchestrator.execute({
      uid: "u_lang_strict",
      agentId: WEB_SEARCH_AGENT_ID,
      input: { query: "test", language: 123 },
    });
    assert.equal(numericLanguage.result.ok, false);
    assert.equal(numericLanguage.result.error?.code, "invalid_input");
  });

  it("safely falls back to 'en' in executeNeuralRequest when settings.language is empty, malformed, missing, or unsupported", async () => {
    const runtimeEdgeCases: Array<{ label: string; rawLang: unknown; query: string }> = [
      { label: "empty", rawLang: "", query: "Edge empty lang alpha" },
      { label: "malformed", rawLang: "bad!!locale@@", query: "Edge malformed lang beta" },
      { label: "missing", rawLang: undefined, query: "Edge missing lang gamma" },
      { label: "unsupported", rawLang: "xx-ZZ-u-ca-foo", query: "Edge unsupported lang delta" },
    ];

    for (const tc of runtimeEdgeCases) {
      let seenHost = "";
      globalThis.fetch = async (input) => {
        const parsed = new URL(String(input));
        if (parsed.hostname.endsWith("wikipedia.org")) {
          seenHost = parsed.hostname;
          return makeWikiResponse(tc.query);
        }
        return makeDdgEmpty();
      };

      const res = await executeNeuralRequest({
        uid: `u_lang_edge_${tc.label}`,
        messages: [{ id: `m_${tc.label}`, role: "user", content: tc.query, timestamp: "12:00" }],
        settings: {
          ...DEFAULT_SETTINGS,
          language: tc.rawLang as AssistantLanguage,
        },
        executionMode: "personal",
        forceWebSearch: true,
      });

      assert.equal(res.agentMeta?.ok, true, `Expected fallback success for "${tc.label}"`);
      assert.equal(seenHost, "en.wikipedia.org", `Expected en fallback for "${tc.label}"`);
    }
  });

  it("succeeds end-to-end through executeNeuralRequest with DEFAULT_SETTINGS.language === 'bilingual'", async () => {
    assert.equal(DEFAULT_SETTINGS.language, "bilingual");

    const seenHosts: string[] = [];
    globalThis.fetch = async (input) => {
      const parsed = new URL(String(input));
      if (parsed.hostname.endsWith("wikipedia.org")) {
        seenHosts.push(parsed.hostname);
        return makeWikiResponse("Test");
      }
      return makeDdgEmpty();
    };

    const enRes = await executeNeuralRequest({
      uid: "u_default_bilingual_en",
      messages: [
        { id: "m_bi_1", role: "user", content: "TypeScript default bilingual", timestamp: "12:00" },
      ],
      settings: DEFAULT_SETTINGS,
      executionMode: "personal",
      forceWebSearch: true,
    });
    assert.equal(enRes.agentMeta?.ok, true);
    assert.equal(enRes.agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
    assert.equal(seenHosts[0], "en.wikipedia.org");

    const bnRes = await executeNeuralRequest({
      uid: "u_default_bilingual_bn",
      messages: [
        { id: "m_bi_2", role: "user", content: "ঢাকা শহর ইতিহাস", timestamp: "12:01" },
      ],
      settings: {
        ...DEFAULT_SETTINGS,
        language: "bilingual" as AssistantLanguage,
      },
      executionMode: "personal",
      forceWebSearch: true,
    });
    assert.equal(bnRes.agentMeta?.ok, true);
    assert.equal(bnRes.agentMeta?.agentId, WEB_SEARCH_AGENT_ID);
    assert.equal(seenHosts[1], "bn.wikipedia.org");
  });
});
