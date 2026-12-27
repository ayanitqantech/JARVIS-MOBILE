# JARVIS External Knowledge & Real-Time Intelligence System — Manifest

Patch file: `JARVIS_KNOWLEDGE_SYSTEM.patch` (308 KB)  
Patch SHA-256: `8a0bd8941dc50b8180745fe258b7b798ff898f1c5ff7b8b2742667a80caa8b7d`  
Patch verification: `git apply --check -p1` passed cleanly against `/tmp/jarvis_baseline`

## File Inventory & SHA-256 Checksums

| Action | File | Purpose | SHA-256 |
| --- | --- | --- | --- |
| ADDED | `KNOWLEDGE_IMPLEMENTATION_PLAN.md` | Phase 0 phased implementation plan | `7970c3f79bdf668b1c6c4153d997b030a29ccfae238ae71fb2f1e461519c09cd` |
| ADDED | `KNOWLEDGE_SOURCE_COMPATIBILITY.md` | Phase 0 evaluation of 12 candidate search/knowledge sources | `3b5d67304c19db8944e9338d189be7f234e41ea6e0cd5001ca7587bcb2702962` |
| ADDED | `KNOWLEDGE_SYSTEM_ARCHITECTURE_AUDIT.md` | Phase 0 audit of baseline repo, Worker, SQLite, auth, and AI routing | `6aa821e6e31ea8126844ec687d98637a67a24f4502d9c38e423aa3557bc42ec3` |
| ADDED | `SEARCH_QUOTA_AND_PROVIDER_ARCHITECTURE.md` | Phase 0 quota and multi-provider architecture spec | `693204b2caf536df8774e84a8293df30fa214c27ff42e1f5c7f272d310cb9495` |
| ADDED | `src/components/settings/SearchKnowledgePanel.tsx` | Settings → Search & Knowledge UI panel | `b64b82af38570d7246924a3ddd63def590873e2c53c0ed064ebcaa5e7e6537a7` |
| ADDED | `src/services/agents/searchProviders/exaSearchAdapter.ts` | Opt-in Exa Search adapter (BYOK/key required) | `688ed3fa5c1fdaf215fb79bacafaa6d55be5cf065d2f5046e77c4eedf041bd62` |
| ADDED | `src/services/agents/searchProviders/firecrawlSearchAdapter.ts` | Firecrawl Search API v2 adapter (web + news, keyless or key) | `3e7e96ad0336b346e6a3258103bb9ba53a1e51f0da5a4094382fc5761f6cc4e4` |
| ADDED | `src/services/agents/searchProviders/searchProviderRegistry.ts` | Multi-provider registry, priority, dedup, consumption stats | `26bc18995b4f893024a9399778772706d9164197eabb7f66b9113bc14aa4d5b9` |
| ADDED | `src/services/agents/searchProviders/tavilySearchAdapter.ts` | Opt-in Tavily Search adapter (BYOK/key required) | `38c81d5de807c43cf00dfa59c8f143a5ebb8333e4425f21118b3255cad3cbeea` |
| ADDED | `src/services/knowledge/knowledgeCache.ts` | Persistent deduplicated knowledge cache with TTL & LRU eviction | `232a9ca17e6d8cc57e214e00070002d4bb9f3235b4ee52f1351e30b31d70e4a6` |
| ADDED | `src/services/knowledge/ragPipeline.ts` | Modular RAG intent classifier, ranker, budget cap, fenced synthesis | `3e704a8444a781138b5496d5b84129376937fbf66c7ebeaadb70b02cea001efa` |
| ADDED | `src/services/knowledge/searchPlanConfig.ts` | Search plan definitions (Free: 10/day, 200/mo) & quota helpers | `e7f1aa0614ac20c2d278e6293834659b2e2d1ba4e6e94c62c28c0921dee9cb8d` |
| ADDED | `src/services/knowledge/searchProviderSettings.ts` | UID-isolated search preferences & BYOK key CRUD/test | `f9004353a1d18dfa4e18926e27e14e2eb9d26b5025a8ad1be747b9a9e3891c01` |
| ADDED | `src/services/knowledge/searchQuotaClient.ts` | Client helper for `/search/usage` and `/search` endpoints | `e187ad44d9a3d25da17eeb9bbff1914cd0aa55857cfb846bd3f7691031d44b11` |
| ADDED | `tests/knowledgeSystem.test.ts` | Regression suite covering 32 knowledge system scenarios | `764187d6d569d4c6f9bbf41cb1d125afe251b4db947e0c2a4d94ea1af6bf6746` |
| ADDED | `workers/jarvis-managed-ai/src/searchHandler.ts` | Worker-side multi-provider failover executor | `b7ae1d31dba4602fe505dd234e68feb2b6c7ed561813eb7c52a722245d4d4faa` |
| MODIFIED | `src/components/SettingsView.tsx` | Wire Search & Knowledge section and row | `e5c352aca1a549cc55c92b15288702ecb4ff28fcf6b595aea965a96474547a44` |
| MODIFIED | `src/components/agents/WebSearchSourcesCard.tsx` | Show domain, provider, published/retrieved dates, Live/Offline cache badge | `df494711f68f8fddc9976266c6d6177784afaea74d478941a5dfef9803d89a41` |
| MODIFIED | `src/services/agents/agents/webSearchAgent.ts` | Integrate 6-provider registry, freshness/sources inputs, dedup | `ef2a16dbe0017f3999afbd95a1a9caaf175fb98769ff73f4416e5c8b1179a5f3` |
| MODIFIED | `src/services/agents/resultFormatter.ts` | Preserve extended source metadata fields safely | `7e9f4845dfbc588732a6e5b87fa560525a20cd46be42b2d5ff898786746ea7ad` |
| MODIFIED | `src/services/agents/searchProviders/types.ts` | Extended provider contracts, metadata, and consumption stats | `0dc7cb50ce2efae4649f045bc81a12635e6c0c19330e4bcdca0e7701bc62adc1` |
| MODIFIED | `src/services/agents/types.ts` | Optional `retrievedAt`, `domain`, `providerId`, `isCached` fields | `538884b2187ebb42567dba61f3b50d97bb8f38264f3dfbdf68a7148f954ba494` |
| MODIFIED | `src/services/neural/neuralController.ts` | Wire RAG pipeline, cache write, offline cache fallback | `19a35bf544c7231a9eafa2dadd94b9dcd9deb223e577eff0599b0820bb70d675` |
| MODIFIED | `src/services/neural/requestClassifier.ts` | Conservative EN/BN current-events/news detection | `1273f15e24aa89d742abd6b1c33871ce2db423377fbb6ff7c150b1eace10fb4a` |
| MODIFIED | `src/services/secureKeyStorage.ts` | Add `"search"` BYOK namespace & UID wipe support | `dae34737982692ceb2d2f7057960f0da129d08439349e15f64cc14600b9c4030` |
| MODIFIED | `src/services/storage/sqliteStore.ts` | Add `knowledge_cache` table, CRUD/prune/clear helpers, extended meta sanitizer | `5a4970208a38a43b3d1a3f26b0f1cdcd457b3a3197fc184180f70a4cd3d2aff8` |
| MODIFIED | `src/types/jarvis.ts` | Add `"knowledge_search"` to `SettingsSection` | `a533976e848b5c1ac7d34faba52badde89a19530b45ed3ef5a4e5ea868040993` |
| MODIFIED | `workers/jarvis-managed-ai/src/index.ts` | Wire `GET /search/usage` and `POST /search` routes | `019e9b658a7c09742820dcdab049977228a6ab0fcc359e4bd761002f4fe17193` |
| MODIFIED | `workers/jarvis-managed-ai/src/platformConfig.ts` | Configurable search plans & quota resolution | `3a284f006948b555c2f99ec59a05bf438298c710a4aa1053544274e432d75695` |
| MODIFIED | `workers/jarvis-managed-ai/src/quotaLedgerDo.ts` | Distributed search quota & provider usage SQLite tables | `33a37105bfd1637eaaeadf2279923ef7b894dc7c8f972cd3c3fee543d4ebfe27` |
| MODIFIED | `workers/jarvis-managed-ai/src/quotaTracker.ts` | Search quota reserve/commit/release & provider usage helpers | `dc963935339ef26d4bb925e0b0b1ce19817c96a582329ede29482f2879b44b34` |
| MODIFIED | `workers/jarvis-managed-ai/wrangler.toml` | Document optional search secrets & quota env vars (no secrets committed) | `ca2f2b8e38ab31adf5e5d44083482729e5a521b3d1dbb08af6af18d475918ce5` |

## Explicitly Unchanged Boundaries

- `firestore.rules`
- `firebase-blueprint.json`
- `src/services/agents/agentOrchestrator.ts`
- `src/components/ChatWorkspace.tsx`
