# JARVIS External Knowledge & Real-Time Intelligence System — Implementation Report

## Summary

Upgraded the existing JARVIS Web Search Agent (`net.web_search`) into a modular, multi-provider, quota-enforced External Knowledge & Real-Time Intelligence System (Phases 0–13) without purchasing or operating a separate server and without modifying Firestore schemas, security rules, or the Agent Orchestrator core.

## Architecture Overview

1. **Multi-Provider Search Registry (`src/services/agents/searchProviders/`)**
   - Supports 6 built-in providers (`firecrawl`, `tavily`, `exa`, `custom_searxng`, `wikimedia`, `duckduckgo_instant`) behind a provider-independent `SearchProviderAdapter` interface.
   - Configurable priority ordering, enable/disable toggles, per-provider timeout/retry policies, automatic failover, URL canonicalization, and cross-provider deduplication preserving highest-priority attribution.
   - Live keyless Firecrawl Search API v2 verified HTTP 200 on both web and news queries.
   - Existing Wikimedia and DuckDuckGo Instant Answer adapters preserved as fallbacks.

2. **Configurable Search Plans & Hard Backend Quota Enforcement (`workers/jarvis-managed-ai/` & `src/services/knowledge/searchPlanConfig.ts`)**
   - Free plan active by default: **10 logical searches / day**, **200 logical searches / month**, configurable via Worker environment variables (`SEARCH_QUOTA_FREE_DAILY`, `SEARCH_QUOTA_FREE_MONTHLY`, `SEARCH_PLANS_JSON`).
   - Enforced on the Cloudflare Worker (`GET /search/usage`, `POST /search`) using Firebase JWT authentication before any external provider calls.
   - One user request invoking multiple providers internally counts as **1 logical search**, while per-provider API usage is tracked separately.
   - Failed requests (where all providers fail) release/refund the reserved logical search slot.
   - Daily resets at `00:00 UTC`; monthly resets at `00:00 UTC` on the 1st of each month.
   - Structured HTTP 429 `SEARCH_QUOTA_EXCEEDED` JSON response returned when limits are reached.

3. **BYOK Search Key Storage & Preferences (`src/services/secureKeyStorage.ts`, `src/services/knowledge/searchProviderSettings.ts`)**
   - Added dedicated `"search"` namespace in `secureKeyStorage` (Android Keystore / iOS Keychain / web session-only memory).
   - Strict UID isolation for both keys and preferences; cleared cleanly on UID wipe.
   - BYOK providers never silently fall back to managed credits.

4. **Persistent Deduplicated Knowledge Cache (`src/services/storage/sqliteStore.ts`, `src/services/knowledge/knowledgeCache.ts`)**
   - Added `knowledge_cache` SQLite table with parameterized queries and IndexedDB/memory web fallback (`kcache:${uid}:`).
   - Pure-JS dual FNV-1a content hashing (zero Node `crypto` dependencies for Capacitor compatibility).
   - Category TTLs: news/current events (15m), general web (6h), tech docs (24h), historical/encyclopedic (7d).
   - Enforces non-cacheable provider rules (`allowPersistentCache === false`), storage caps (300 entries / 2 MiB per UID), expired-first then LRU eviction, and offline fallback retrieval clearly marked `isCached: true`.

5. **Modular RAG Pipeline (`src/services/knowledge/ragPipeline.ts`, `src/services/neural/neuralController.ts`, `src/services/neural/requestClassifier.ts`)**
   - English and Bengali intent classification (`news`, `current_events`, `tech_docs`, `historical`, `comparison`, `general_fact`, `cached_lookup`).
   - Relevance ranking (keyword overlap, recency boost, language script match, trusted domain boost) with context budget capping.
   - Untrusted external content fenced inside `<UNTRUSTED_EXTERNAL_DATA>` with fence-breakout escaping and control-character stripping.
   - Synthesis rules prohibit inventing publication dates and explicitly require labeling cached/offline results as non-live.

6. **UI Updates (`src/components/agents/WebSearchSourcesCard.tsx`, `src/components/settings/SearchKnowledgePanel.tsx`, `src/components/SettingsView.tsx`, `src/types/jarvis.ts`)**
   - `WebSearchSourcesCard` displays domain, provider attribution, `publishedAt` (only when present), `retrievedAt`, and `Live` / `Offline cache` indicators.
   - Added Settings → **Search & Knowledge** panel with quota usage progress bars, UTC reset times, 6-provider priority/toggle controls, custom HTTPS SearXNG URL validation, BYOK key save/test/remove, and local cache stats/clear control.
   - Preserved existing `webSearchMode` toggle in `ChatWorkspace.tsx` unchanged.

## Security & Privacy Safeguards

- Zero hardcoded API keys or credentials; optional Worker secrets documented in `wrangler.toml` only.
- Parameterized SQL queries throughout `sqliteStore.ts` and `quotaLedgerDo.ts`.
- Strict HTTPS-only validation on external URLs and custom SearXNG endpoints; unsafe schemes (`http:`, `javascript:`) rejected.
- Untrusted external snippets stripped of HTML/control chars and fenced against prompt injection.
- Strict per-UID isolation across cache, preferences, quotas, and BYOK key storage.
- `firestore.rules`, `firebase-blueprint.json`, and Firestore schemas remain completely untouched.

## Verification Results

- **TypeScript (`npm run lint` / `tsc --noEmit`)**: PASS (0 errors).
- **Build (`npm run build` / `vite build && npm run build:server`)**: PASS (`dist/` + `server.js` built cleanly).
- **Full Test Suite (`node --import tsx --test --test-force-exit tests/*.test.ts`)**: **274 tests across 48 suites** — **274 pass / 0 fail** (including all 10 new suites covering 32 regression scenarios in `tests/knowledgeSystem.test.ts` and re-verified `tests/webSearchIntegration.test.ts` after final comment update).
- **Patch Round-Trip (`git apply --check -p1 JARVIS_KNOWLEDGE_SYSTEM.patch`)**: PASS against clean copy of `/tmp/jarvis_baseline`.

## Remaining Limitations

- **Distributed Quota Durable Object (`QUOTA_LEDGER_DO`)**: Remains commented out in `workers/jarvis-managed-ai/wrangler.toml` to match the existing deployment config. Until enabled and deployed in the Cloudflare dashboard, the Worker falls back gracefully to isolate-local quota enforcement (`distributed: false`).
- **Cloudflare Worker Deployment**: Updated Worker code and optional secrets (`FIRECRAWL_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`) have not been deployed to Cloudflare from this environment.
- **Android / iOS Native Runtime**: Not tested on a physical Android/iOS device or emulator (no APK built or claimed tested). SQLite schema and pure-JS hashing are verified by static compilation and web fallback tests.
- **Keyless Provider Rate Limits**: Free keyless Firecrawl, Wikimedia, and DuckDuckGo endpoints enforce upstream IP rate limits and cannot be treated as unlimited.
- **Brave Search**: Evaluated in Phase 0 and deferred due to commercial-caching restrictions and credit-card requirement.
