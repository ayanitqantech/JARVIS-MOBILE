# JARVIS External Knowledge & Real-Time Intelligence Implementation Plan (Phase 0)

**Date**: 2026-12-27  
**Guiding Constraints**:
- Zero separate paid servers or VPS.
- Zero modifications to `firestore.rules`, `firebase-blueprint.json`, or Firestore schemas.
- Preserve existing Web Search toggle, Agent Orchestrator invariants, Managed AI vs Personal BYOK separation, and existing test suite.
- Support >=5 independent search providers with failover and single logical-search quota accounting.
- Free plan default: **10 daily / 200 monthly logical searches** per user, enforced on the trusted backend (UTC resets, atomic reserve/commit/release).

---

## Phased Execution Plan

| Phase | Scope | Key Files |
|---|---|---|
| **Phase 0** | Mandatory repo audit, compatibility evaluation, architecture docs | `KNOWLEDGE_SYSTEM_ARCHITECTURE_AUDIT.md`, `KNOWLEDGE_SOURCE_COMPATIBILITY.md`, `KNOWLEDGE_IMPLEMENTATION_PLAN.md`, `SEARCH_QUOTA_AND_PROVIDER_ARCHITECTURE.md` |
| **Phase 1** | Firecrawl Search API v2 adapter (`web` + `news`, keyless + optional Worker Secret/BYOK, HTTPS validation, Markdown/HTML sanitization, timeout/retry/cancel) | `src/services/agents/searchProviders/firecrawlSearchAdapter.ts` |
| **Phase 2** | Multi-provider Search Provider Registry (>=5 providers: Firecrawl, Tavily, Exa, Custom SearXNG, Wikimedia, DuckDuckGo Instant Answer), priority order, enable/disable, failover, cross-provider dedup, attribution, per-provider consumption tracking | `src/services/agents/searchProviders/types.ts`, `searchProviderRegistry.ts`, `tavilySearchAdapter.ts`, `exaSearchAdapter.ts`, `src/services/agents/agents/webSearchAgent.ts` |
| **Phase 3** | Hard backend logical Search Quota system (10/day, 200/month UTC; atomic reserve/commit/release; concurrent safety; `SEARCH_QUOTA_EXCEEDED` JSON on HTTP 429; failed-request refund; Worker `/search` & `/search/usage` routes) | `workers/jarvis-managed-ai/src/platformConfig.ts`, `quotaLedgerDo.ts`, `quotaTracker.ts`, `index.ts`, `wrangler.toml`, `src/services/knowledge/searchQuotaClient.ts` |
| **Phase 4** | Future Plan & Monetization readiness (centralized Free [active], Pro, Premium, Custom plan configs; backend entitlement validation; zero billing/payment dependencies) | `src/services/knowledge/searchPlanConfig.ts`, `workers/jarvis-managed-ai/src/platformConfig.ts` |
| **Phase 5** | Personal BYOK Search Provider keys & non-secret preferences (UID-isolated `SecureKeyStore`, `"search"` namespace, add/update/test/disable/delete, no silent fallback to managed key, no managed credit deduction) | `src/services/secureKeyStorage.ts`, `src/services/knowledge/searchProviderSettings.ts` |
| **Phase 6** | External knowledge source compatibility evaluation (documented in `KNOWLEDGE_SOURCE_COMPATIBILITY.md`; no large APK datasets) | `KNOWLEDGE_SOURCE_COMPATIBILITY.md` |
| **Phase 7** | Persistent deduplicated SQLite `knowledge_cache` (+ IndexedDB/memory web fallback, content hash, language, `publishedAt`, `retrievedAt`, `lastVerifiedAt`, TTL/LRU eviction, storage cap, offline retrieval, non-cacheable provider enforcement, UID wipe) | `src/services/storage/sqliteStore.ts`, `src/services/knowledge/knowledgeCache.ts` |
| **Phase 8** | Modular RAG retrieval pipeline (Query → Intent Classification → Retrieval → Relevance Ranking → Context Budget Selection → Fenced AI Synthesis → Citations; English & Bengali) | `src/services/knowledge/ragPipeline.ts`, `src/services/neural/requestClassifier.ts`, `src/services/neural/neuralController.ts` |
| **Phase 9** | Real-time intelligence handling (current events, news, tech docs, historical lookup, source comparison, cache fallback when offline; honest freshness/empty states; never invent dates) | `src/services/knowledge/ragPipeline.ts`, `src/services/agents/agents/webSearchAgent.ts` |
| **Phase 10** | Minimal UI updates using existing JARVIS design tokens: enhance `WebSearchSourcesCard.tsx` (`publishedAt`, `retrievedAt`, cached/live badge, domain, provider) and add Settings → Search & Knowledge panel (Usage + Providers + BYOK) | `src/components/agents/WebSearchSourcesCard.tsx`, `src/components/settings/SearchKnowledgePanel.tsx`, `src/components/SettingsView.tsx`, `src/types/jarvis.ts` |
| **Phase 11** | Security & reliability verification (no hardcoded keys, HTTPS-only, untrusted-data fencing, strict UID isolation, SSRF guards, parameterized SQL, CORS checks) | Cross-cutting audit across all modified/new modules |
| **Phase 12** | Comprehensive regression tests (32 required scenarios), full test suite, `tsc --noEmit`, `npm run build` | `tests/knowledgeSystem.test.ts` |
| **Phase 13** | Baseline round-trip patch verification, manifest with SHA-256 checksums, final implementation report | `JARVIS_KNOWLEDGE_SYSTEM.patch`, `JARVIS_KNOWLEDGE_SYSTEM_MANIFEST.md`, `JARVIS_KNOWLEDGE_SYSTEM_REPORT.md` |

---

## Security & Trust Boundaries

1. **Secrets**: Managed provider keys live only in Cloudflare Worker Secrets (`FIRECRAWL_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`). Personal BYOK keys live only in device `SecureKeyStore` (Android Keystore / iOS Keychain / Web session memory) under namespace `"search"`.
2. **Quota Integrity**: Clients never send authoritative counters or plan tiers. The Worker derives UID from a verified Firebase JWT, loads plan entitlements from server config, and reserves quota atomically before making any outbound search call.
3. **Untrusted Content**: All external titles, snippets, and URLs are entity-decoded, HTML/Markdown-stripped, redacted, HTTPS-validated, and fenced inside `<UNTRUSTED_EXTERNAL_DATA>`. Prompt instructions embedded inside retrieved web pages are never executed.
4. **Database Safety**: All SQLite and Durable Object SQL queries use parameterized `?` bindings. Firestore rules and schemas remain untouched.
5. **No Silent Cross-Pool Fallback**: Managed search never touches user BYOK keys; BYOK search never silently falls back to managed credentials.
