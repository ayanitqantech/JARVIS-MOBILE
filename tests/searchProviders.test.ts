import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import {
  executeWebSearch,
  formatSearchResultsForContext,
  testSearchProviderConnection,
} from "../src/services/search/searchService";
import { handleWorkerSearch } from "../workers/jarvis-managed-ai/src/search";

describe("Secure Search Architecture (Worker-Proxied, Zero Client Keys)", () => {
  beforeEach(() => {
    setApiClientFetchForTests(null);
    setApiClientTokenProviderForTests(null);
  });

  it("frontend executeWebSearch calls authenticated Worker POST /search without any API key", async () => {
    let capturedUrl = "";
    let capturedAuth = "";
    let capturedBody = "";

    setApiClientTokenProviderForTests(async () => "firebase_id_token_test");
    setApiClientFetchForTests(async (input, init) => {
      capturedUrl = String(input);
      capturedAuth = new Headers(init?.headers).get("Authorization") || "";
      capturedBody = String(init?.body || "");
      return Response.json(
        {
          provider: "brave",
          fallbackUsed: true,
          requestId: "req_search_ui_1",
          results: [
            {
              title: "Example Result",
              url: "https://example.com/article",
              snippet: "Verified snippet",
              source: "brave",
            },
          ],
        },
        { status: 200, headers: { "X-Jarvis-Provider": "brave" } }
      );
    });

    const res = await executeWebSearch({
      query: "JARVIS AI",
      provider: "auto",
      maxResults: 3,
      workerBaseUrl: "https://worker.example.com",
    });

    assert.equal(capturedUrl, "https://worker.example.com/search");
    assert.equal(capturedAuth, "Bearer firebase_id_token_test");
    assert.equal(capturedBody.includes("apiKey"), false);
    assert.equal(capturedBody.includes("api_key"), false);
    assert.equal(res.provider, "brave");
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.results[0].url, "https://example.com/article");

    const formatted = formatSearchResultsForContext(res);
    assert.match(formatted, /Live Web Search Results/);
    assert.match(formatted, /Brave Search/);
    assert.match(formatted, /https:\/\/example\.com\/article/);

    const ping = await testSearchProviderConnection({
      provider: "brave",
      workerBaseUrl: "https://worker.example.com",
    });
    assert.equal(ping.ok, true);
    assert.equal(ping.provider, "brave");
  });

  it("frontend rejects empty query, auth failures, rate limits, and malformed responses", async () => {
    await assert.rejects(() => executeWebSearch({ query: "   " }), /cannot be empty/i);

    setApiClientTokenProviderForTests(async () => "tok");
    setApiClientFetchForTests(async () =>
      Response.json({ error: "Authentication required." }, { status: 401 })
    );
    await assert.rejects(
      () => executeWebSearch({ query: "test", workerBaseUrl: "https://worker.example.com" }),
      /Authentication required/i
    );

    setApiClientFetchForTests(async () =>
      Response.json({ error: "Rate limit exceeded." }, { status: 429 })
    );
    await assert.rejects(
      () => executeWebSearch({ query: "test", workerBaseUrl: "https://worker.example.com" }),
      /Rate limit/i
    );

    setApiClientFetchForTests(async () => Response.json({ unexpected: true }, { status: 200 }));
    await assert.rejects(
      () => executeWebSearch({ query: "test", workerBaseUrl: "https://worker.example.com" }),
      /malformed/i
    );
  });

  it("Worker search handler supports Tavily, Brave, Exa, Auto fallback without duplicate calls", async () => {
    const missing = await handleWorkerSearch({ env: {}, query: "hello" });
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.status, 503);

    const calls: string[] = [];
    const okRes = await handleWorkerSearch({
      env: { TAVILY_API_KEY: "tvly-1234567890abcdef", BRAVE_API_KEY: "BSA1234567890abcdef", EXA_API_KEY: "exa-key-1" },
      query: "JARVIS",
      fetcher: async (input) => {
        calls.push(String(input));
        return Response.json({
          results: [{ title: "T", url: "https://example.com/t", content: "snippet" }],
        });
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(calls.length, 1);

    calls.length = 0;
    const fbRes = await handleWorkerSearch({
      env: { TAVILY_API_KEY: "tvly-1234567890abcdef", BRAVE_API_KEY: "BSA1234567890abcdef" },
      query: "JARVIS",
      fetcher: async (input) => {
        calls.push(String(input));
        if (String(input).includes("tavily")) return new Response("rate", { status: 429 });
        return Response.json({
          web: { results: [{ title: "B", url: "https://example.com/b", description: "brave snippet" }] },
        });
      },
    });
    assert.equal(fbRes.ok, true);
    if (fbRes.ok) {
      assert.equal(fbRes.provider, "brave");
      assert.equal(fbRes.fallbackUsed, true);
    }
    assert.equal(calls.length, 2);
  });
});
