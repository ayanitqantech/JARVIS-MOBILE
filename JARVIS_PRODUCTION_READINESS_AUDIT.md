# JARVIS External Knowledge System — Production Readiness & Deployment Audit

**Audit Date:** 2026-12-28  
**Target Worker:** `https://jarvis-managed-ai.ajmainadilyt.workers.dev`  
**Firebase Project:** `gen-lang-client-0699154599`  
**Production Verdict:** **NOT READY FOR FULL PRODUCTION** (Critical P0 blockers identified below; zero production configs or secrets were modified, and nothing was deployed or pushed).

---

## Executive Summary

| Area | Status | Key Finding |
| :--- | :--- | :--- |
| **1. Durable Quota Enforcement** | **FAIL (P0)** | `QUOTA_LEDGER_DO` binding and migration are commented out in `wrangler.toml`; `/search` rate limiter is isolate-local; client `X-Request-Id` can collide with `INSERT OR REPLACE`; DO 500 errors masquerade as HTTP 429 `SEARCH_QUOTA_EXCEEDED`. Minimal fix prepared in `JARVIS_DURABLE_QUOTA_FIX.patch`. |
| **2. Client → Worker Search Routing** | **FAIL (P0)** | `callBackendManagedSearch()` exists in `src/services/knowledge/searchQuotaClient.ts` but is **never called** by `webSearchAgent.ts` or `neuralController.ts`. Normal chat searches bypass Worker `/search` and backend quotas entirely. |
| **3. Settings / BYOK Wiring** | **FAIL (P1)** | `SearchKnowledgePanel.tsx` saves provider priority, toggles, Custom SearXNG URL, and BYOK keys, but `bootstrapAgents.ts` / `neuralController.ts` never reads `loadSearchPreferences()` or `getSearchProviderApiKey()`. |
| **4. Wikipedia & Wikidata** | **PARTIAL (P1)** | Live upstream APIs all pass (HTTP 200 for EN/BN Wikipedia search, latest revisions, and Wikidata `wbsearchentities`), **but** article revisions (`prop=revisions`), Wikidata entity lookup, and independent Wikimedia throttling are **not implemented** in code yet. |
| **5. Search Providers** | **PARTIAL (P1)** | Live tested: Firecrawl keyless web & news (HTTP 200), Wikimedia (HTTP 200), DuckDuckGo Instant (HTTP 202). **NOT live-tested:** Tavily, Exa, Custom SearXNG (no API key / instance provided). Worker `searchHandler.ts` omits Wikimedia `publishedAt`, DuckDuckGo `Results`/`RelatedTopics`, and `custom_searxng` runner. |
| **6. Cloudflare Deployment** | **PARTIAL (P1)** | Live Worker already serves `/health` (200), `/config` (200, includes `searchQuota`), `/search` & `/search/usage` (401 auth required), `/__nonexistent_probe__` (404), and CORS preflight (204). However, `QUOTA_LEDGER_DO` is not bound in `wrangler.toml`, and `wrangler` CLI is not installed in this container. |
| **7. Android / Capacitor** | **STATIC PASS / UNTESTED (P2)** | `capacitor.config.ts`, `AndroidManifest.xml`, `SecureKeyStorePlugin.java`, and `sqliteStore.ts` (`knowledge_cache`) are compatible on static inspection, **but** `android/app/src/main/assets/public/` does **not** yet contain the new `SearchKnowledgePanel` bundle (`cap:sync` not re-run), and **no physical Android device test was performed**. |

---

## 1. Durable Quota Enforcement Audit

Free Plan limits preserved: **10 daily / 200 monthly logical searches** (UTC rollover).

### Concrete Issues Found in Current Code

1. **Isolate-local tracking IS still active (P0)** — `workers/jarvis-managed-ai/wrangler.toml` (lines 46–52):
   - Both `[[durable_objects.bindings]]` (`QUOTA_LEDGER_DO` → `QuotaLedgerDurableObject`) and `[[migrations]]` (`tag = "v1"`, `new_sqlite_classes = ["QuotaLedgerDurableObject"]`) are **commented out**.
   - Without `QUOTA_LEDGER_DO`, `reserveSearchQuotaDistributed()`, `reserveWorkerQuotaDistributed()`, `getSearchQuotaUsageDistributed()`, and `recordSearchProviderUsageDistributed()` fall back to in-memory `Map`s (`distributed: false`), which reset on cold starts and are NOT shared across global edge isolates.
   - *Conclusion:* Current isolate-local counters are **NOT production-safe**.

2. **`/search` rate limiter bypasses Durable Object even when bound (P0)** — `workers/jarvis-managed-ai/src/index.ts` (lines 490–494):
   - Calls isolate-local `checkSlidingWindowRateLimit({ key: "/search:${caller.uid}", ... })`, whereas `/chat/completions` and `/models` (lines 676–715) route through `env.QUOTA_LEDGER_DO` `/rate-check`.

3. **Client-supplied `X-Request-Id` idempotency collision / overwrite bug (P0)** — `workers/jarvis-managed-ai/src/index.ts` (lines 304–307, 551, 861) and `workers/jarvis-managed-ai/src/quotaLedgerDo.ts` (line 221):
   - `index.ts` passes client-supplied `X-Request-Id` directly as `reservationId`.
   - `quotaLedgerDo.ts` uses `INSERT OR REPLACE INTO ${inflightTable}`. Two concurrent requests carrying the same `X-Request-Id` overwrite/share a single reservation row, allowing quota bypass or cross-request commit/release interference.

4. **DO error masked as HTTP 429 `SEARCH_QUOTA_EXCEEDED` (P1)** — `workers/jarvis-managed-ai/src/quotaTracker.ts` (lines 306–334, 415–420):
   - `reserveDistributed()` does not check `res.ok && res.status !== 429`; if the DO returns HTTP 500/503 with `{ error: "..." }`, it returns `{ ok: false, scope: "daily", dailyUsed: 0 }`, which `index.ts` maps to HTTP 429 `SEARCH_QUOTA_EXCEEDED` instead of HTTP 503.
   - `getSearchQuotaUsageDistributed()` similarly ignores `!res.ok`.

5. **Missing `distributed` flag on `POST /search` response (P2)** — `workers/jarvis-managed-ai/src/index.ts` (lines 624–634):
   - `GET /search/usage` includes `distributed`, while `POST /search` `quota` omits `distributed: updatedUsage.distributed`.

### What Already Works Well in `QuotaLedgerDurableObject`
- Per-UID single-threaded SQLite Durable Object (`idFromName(caller.uid)`).
- Atomic reservation check (`dailyUsed + activeDaily >= dailyLimit`, `monthlyUsed + activeMonthly >= monthlyLimit`).
- Original UTC bucket preserved on `commit()` to prevent midnight rollover skew (`handleCommitFor`).
- Idempotent `handleCommitFor` (`settled: false` on replay) and `handleReleaseFor` (`released: false` on replay).
- Stale in-flight reservation cleanup (`STALE_RESERVATION_TTL_MS`).
- Note: `commit()`/`release()` in `quotaTracker.ts` still swallow non-2xx DO responses passively (fails conservative — slot remains reserved until stale TTL expires rather than under-counting).

### Minimal Standalone Fix Patch Prepared
- File: `JARVIS_DURABLE_QUOTA_FIX.patch` (applied cleanly via `git apply --check -p1`, **NOT** applied to the repo or deployed).
- Changes limited to 4 files:
  1. `workers/jarvis-managed-ai/wrangler.toml`: uncomments `QUOTA_LEDGER_DO` binding and `v1` SQLite migration.
  2. `workers/jarvis-managed-ai/src/quotaLedgerDo.ts`: checks for active `reservation_id` (returns HTTP 409) and switches `INSERT OR REPLACE` → `INSERT OR IGNORE`.
  3. `workers/jarvis-managed-ai/src/quotaTracker.ts`: throws on non-429 DO error responses in `reserveDistributed()` and `getSearchQuotaUsageDistributed()`.
  4. `workers/jarvis-managed-ai/src/index.ts`: routes `/search` rate limiting through `QUOTA_LEDGER_DO` `/rate-check` (failing closed with HTTP 503), always generates independent server-side `reservationId` via `generateWorkerRequestId()`, catches DO reserve errors → HTTP 503, and includes `distributed: updatedUsage.distributed` in `POST /search` response.

---

## 2. Wikipedia & Wikidata Verification

### Live Upstream API Tests (2026-12-28)

| Endpoint / Check | HTTP Status | Latency | Result Summary |
| :--- | :---: | :---: | :--- |
| English Wikipedia Search (`en.wikipedia.org/w/api.php?action=query&list=search&srsearch=TypeScript&srlimit=2`) | **200 OK** | 663 ms | 2 hits; #1 `TypeScript` (`pageid: 8157205`, `timestamp: 2026-12-24T05:36:23Z`), `ACAO: *`. |
| English Wikipedia Latest Revision (`prop=revisions&titles=TypeScript&rvprop=ids\|timestamp&rvlimit=1`) | **200 OK** | 295 ms | `revid: 1393092415`, `parentid: 1391678627`, `timestamp: 2026-12-24T05:36:23Z`. |
| Bengali Wikipedia Search (`bn.wikipedia.org/w/api.php?action=query&list=search&srsearch=বাংলাদেশ&srlimit=2`) | **200 OK** | 621 ms | 2 hits; #1 `বাংলাদেশ` (`pageid: 822`, `timestamp: 2026-12-27T07:13:07Z`), `ACAO: *`. |
| Bengali Wikipedia Latest Revision (`prop=revisions&titles=বাংলাদেশ&rvprop=ids\|timestamp&rvlimit=1`) | **200 OK** | 311 ms | `revid: 9375682`, `parentid: 9372317`, `timestamp: 2026-12-27T07:13:07Z`. |
| Wikidata Entity Lookup EN (`wbsearchentities&search=TypeScript&language=en`) | **200 OK** | 490 ms | 2 hits; #1 `Q978185` (`TypeScript` — "programming language, superset of JavaScript..."). |
| Wikidata Entity Lookup BN (`wbsearchentities&search=বাংলাদেশ&language=bn`) | **200 OK** | 382 ms | 2 hits; #1 `Q902` (returned English label `"Bangladesh"` — pass `uselang=bn` when Bengali labels are desired). |

### Code Integration Gaps
- **Bengali & English Wikipedia Search:** Implemented in `src/services/agents/searchProviders/wikimediaSearchAdapter.ts` (includes `publishedAt: e.timestamp`) and `workers/jarvis-managed-ai/src/searchHandler.ts`.
  - *Gap:* Worker `runWikimedia()` (lines 488–505) drops `publishedAt` (`e.timestamp`) and does not include CC BY-SA 4.0 attribution metadata.
- **Latest article revisions (`prop=revisions`):** **NOT implemented** anywhere in `src/` or `workers/`. Upstream works (HTTP 200).
- **Wikidata entity lookup (`wbsearchentities`):** **NOT implemented** anywhere in `src/` or `workers/`. Upstream works (HTTP 200).
- **Independent Wikimedia/Wikidata throttling without consuming paid Search quota:** **NOT implemented** separately from the general search quota. Because `wikimedia` runs inside `/search`, it still counts against the user's 10/day / 200/month logical search quota when called via the Worker.

---

## 3. Search Provider Verification Matrix

| Provider | Live API Test Performed? | HTTP Status & Latency | Result / Notes |
| :--- | :---: | :---: | :--- |
| **Firecrawl Search API v2 (keyless web)** | **Yes** | **200 OK** (1371 ms) | `success: true`, 2 web results, `creditsUsed: 2`. **IP rate-limited; NOT guaranteed permanently free or unlimited.** Shared Cloudflare Worker egress IPs require `FIRECRAWL_API_KEY` secret for production reliability. |
| **Firecrawl Search API v2 (keyless news)** | **Yes** | **200 OK** (2307 ms) | `success: true`, 2 news results, `creditsUsed: 2`. |
| **Wikimedia / Wikipedia (EN & BN)** | **Yes** | **200 OK** (621–663 ms) | Keyless, CC BY-SA 4.0 attribution required. Works directly from browser/Worker. |
| **DuckDuckGo Instant Answer** | **Yes** | **202** (`ok: true`, 214 ms) | Returned `AbstractText` (969 chars), `AbstractURL`, `ResultsCount: 1`, `RelatedTopicsCount: 13`, `content-type: application/x-javascript`. *Gap:* Worker `runDuckDuckGoInstant()` drops `Results` and `RelatedTopics` and lacks the client adapter's HTML-challenge check. |
| **Tavily** | **No** | Not tested | No API key provided. Adapter disabled by default without key (unit-tested with mocks only). |
| **Exa** | **No** | Not tested | No API key provided. Adapter disabled by default without key (unit-tested with mocks only). |
| **Custom SearXNG** | **No** | Not tested | No user-supplied HTTPS instance URL. *Gap:* Allowed in `wrangler.toml` `SEARCH_PLANS_JSON` example, but Worker `searchHandler.ts` has no `custom_searxng` runner yet (client-only). |

### Isolation, Failover, Deduplication & Routing
- **Failover & deduplication:** Verified by unit tests (`tests/knowledgeSystem.test.ts` — 10/10 passing). One logical search counts as 1 quota unit even when multiple fallback providers execute.
- **Personal BYOK isolation:** Verified by unit tests in `searchProviderSettings.ts` — keys stored strictly via `secureKeyStorage.ts`, never logged or sent to managed backend, zero silent fallback to managed credits inside `searchProviderSettings.ts`.
- **Critical runtime gap:** `callBackendManagedSearch()` is **not called** anywhere in `src/` outside its own definition, and `loadSearchPreferences()` / `getSearchProviderApiKey()` are **not called** by `bootstrapAgents.ts` or `neuralController.ts`. Wiring both into chat search execution is required before production enforcement and BYOK routing take effect end-to-end.

---

## 4. Cloudflare Deployment Readiness

### Live Read-Only Endpoint Probes (2026-12-28)
Target: `https://jarvis-managed-ai.ajmainadilyt.workers.dev`

| Probe | Status | Latency | Notes |
| :--- | :---: | :---: | :--- |
| `GET /health` | **200 OK** | 196 ms | `service: "jarvis-managed-ai"`, `maintenance: false` |
| `GET /config` | **200 OK** | 32 ms | Includes `"searchQuota":{"free":{"dailyLimit":10,"monthlyLimit":200,"maxResults":5,"allowedProviders":["firecrawl","wikimedia","duckduckgo_instant","custom_searxng"]}}` |
| `GET /__nonexistent_probe__` | **404** | — | `{"error":"Not found.","errorType":"model"}` (confirms `/search*` routes are real, not catch-all) |
| `GET /search/usage` (unauth) | **401** | 14 ms | `Authentication required. Please sign in to use JARVIS.` |
| `POST /search` (unauth) | **401** | 55 ms | `Authentication required. Please sign in to use JARVIS.` |
| `OPTIONS /search` (`Origin: https://localhost`) | **204** | 26 ms | `ACAO: https://localhost`, `ACAM: GET, POST, OPTIONS`, `ACAH: Content-Type, Authorization` |
| `OPTIONS /search` (`Origin: https://gen-lang-client-0699154599.web.app`) | **204** | 28 ms | `ACAO: https://gen-lang-client-0699154599.web.app` |

### Bindings, Secrets, CORS & Auth
- **Required secret (set via `wrangler secret put`, never printed or committed):** `GROQ_API_KEY`.
- **Optional search provider secrets:** `FIRECRAWL_API_KEY` (strongly recommended for production to avoid shared Worker IP rate limits), `TAVILY_API_KEY`, `EXA_API_KEY`.
- **Durable Object binding & migration:** Commented out in `wrangler.toml` (`QUOTA_LEDGER_DO`, `QuotaLedgerDurableObject`, `tag = "v1"`, `new_sqlite_classes`). Unblock via `JARVIS_DURABLE_QUOTA_FIX.patch` only after confirming SQLite Durable Objects are enabled on the Cloudflare account.
- **CORS (`workers/jarvis-managed-ai/src/cors.ts`):** Allows Android (`https://localhost`), iOS (`capacitor://localhost`, `app://localhost`), local dev ports, and Firebase Hosting (`gen-lang-client-0699154599.web.app` / `.firebaseapp.com`). Add staging/preview origins via `ALLOWED_CORS_ORIGINS`. Note: `Access-Control-Allow-Headers` does **not** include `X-Request-Id`; do not send custom `X-Request-Id` from browser clients unless added.
- **Authentication (`workers/jarvis-managed-ai/src/firebaseJwt.ts`):** RS256 only, validates `iss`, `aud`, `sub`, `exp`, `iat`, `auth_time` with 30s skew, JWKS caching + unknown-`kid` rotation refresh, and `ALLOW_ANONYMOUS_USERS` gate.
- **Tooling note:** `wrangler` CLI is not installed in this container. No deployment, secret change, or production config edit was executed.

---

## 5. Android / Capacitor Verification (Static Only)

> **Important:** No physical Android device or emulator test was executed in this audit.

- **SDK configuration (`android/variables.gradle`):** `minSdkVersion = 24`, `compileSdkVersion = 36`, `targetSdkVersion = 36`.
- **WebView security (`capacitor.config.ts`, `AndroidManifest.xml`):** `androidScheme: "https"`, `allowMixedContent: false`, `webContentsDebuggingEnabled: false`, `usesCleartextTraffic="false"`. Matches HTTPS-only provider validation and Worker CORS `https://localhost`.
- **Native plugins (`android/app/src/main/assets/capacitor.plugins.json` & Java sources):** `@capacitor-community/sqlite` `8.1.1` and `@capacitor/app` registered; custom `SecureKeyStorePlugin.java` accepts arbitrary validated namespaces (`VALID_NAMESPACE_PATTERN`), including `"search"` used by `secureKeyStorage.ts`.
- **Offline cache (`src/services/storage/sqliteStore.ts`):** `DB_VERSION = 1` with `CREATE TABLE IF NOT EXISTS knowledge_cache (...)` executed idempotently on every `conn.open()`, supporting both fresh installs and upgrades. Pure-JS FNV-1a fingerprinting in `knowledgeCache.ts` has zero Node `crypto` dependencies.
- **Stale Android web bundle (P2):** `android/app/src/main/assets/public/` does **not** currently contain `SearchKnowledgePanel` / `searchProviders` / `Search Usage` strings — `npm run cap:sync` must be run before building the next APK.
- **Settings UI (`src/components/settings/SearchKnowledgePanel.tsx`):** Cleanly handles quota display, provider reordering/toggles, Custom SearXNG HTTPS validation, BYOK save/test/delete, and cache stats/clear.

---

## 6. Test Results

### Baseline Suite Run (Current Repo, Unmodified)
Command: `node --import tsx --test --test-force-exit tests/jarvisManagedAiWorker.test.ts tests/knowledgeSystem.test.ts`
- **Result:** **16/16 passed**, 0 failed (`duration_ms: 1046.78`).
  - `tests/jarvisManagedAiWorker.test.ts`: 6/6 passed (Worker URL, CORS allow/block, RS256 JWT verification, anonymous/email-verification gates, `/models` & `/chat/completions` proxy + SSE, upstream error sanitization & rate limits).
  - `tests/knowledgeSystem.test.ts`: 10/10 passed (intent classification, Firecrawl adapter states, 5+ provider dedup & orchestrator compatibility, cache TTL/eviction/UID isolation, prompt-injection fencing, Tavily/Exa key checks, daily/monthly quota + concurrency + refunds, BYOK isolation, Worker failover, `sqliteStore` URL sanitization).

### Standalone Patch Verification (`JARVIS_DURABLE_QUOTA_FIX.patch`)
- `git apply --check -p1 JARVIS_DURABLE_QUOTA_FIX.patch`: **PASSED** (cleanly applies to current repo; repo left unmodified).
- Direct Node verification against patched `QuotaLedgerDurableObject` & `quotaTracker` (in-memory SQL mock, 6 scenarios): **6/6 PASSED**
  1. Duplicate `reservationId` returns HTTP `409 Conflict` (no overwrite).
  2. Double `release()` is idempotent (`released: true` → `released: false`).
  3. 15 parallel requests vs 10 daily / 200 monthly limit → exactly 10 granted, 5 denied (`scope: "daily"`, `distributed: true`).
  4. Double `commit()` is idempotent (`settled: false`).
  5. Monthly limit rejection enforced (`scope: "monthly"`).
  6. DO HTTP `500` throws instead of masquerading as HTTP `429 SEARCH_QUOTA_EXCEEDED`; midnight UTC rollover charges original reservation date bucket (`dailyUsed` stays 10 on day 1, 0 on day 2, `monthlyUsed` 10).
- Note: Full `tests/jarvisManagedAiWorker.test.ts` and `tests/knowledgeSystem.test.ts` were run on the unmodified repo (16/16 pass). Earlier full-repo suite results (274/274) were from the prior implementation task and were not re-run in this read-only audit turn.

---

## 7. Prioritized Action Items Before Production Launch

1. **[P0] Wire chat search routing to Worker `POST /search`** (and `loadSearchPreferences` / `getSearchProviderApiKey` for BYOK mode) so quotas and provider settings are enforced in live chat.
2. **[P0] Apply `JARVIS_DURABLE_QUOTA_FIX.patch`** and enable Cloudflare SQLite Durable Objects (`QUOTA_LEDGER_DO` + `v1` migration) in staging, then production.
3. **[P1] Provision `FIRECRAWL_API_KEY` Worker secret** (via `wrangler secret put`) to avoid shared Worker IP keyless rate limits.
4. **[P1] Complete Worker parity gaps:** pass Wikimedia `publishedAt` + CC BY-SA 4.0 attribution, parse DuckDuckGo `Results`/`RelatedTopics` + HTML challenge check, and either add Worker `custom_searxng` support or remove it from Worker `allowedProviders`.
5. **[P1] Implement Wikipedia `prop=revisions`, Wikidata `wbsearchentities` (`uselang=bn` for Bengali), and independent Wikimedia throttling** if required to bypass paid search quota.
6. **[P2] Run `npm run cap:sync`** and execute physical Android device verification before releasing an APK.
