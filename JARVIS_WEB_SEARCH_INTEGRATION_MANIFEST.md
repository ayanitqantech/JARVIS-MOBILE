# JARVIS Mobile — Web Search Full Integration Manifest

- **Repository:** `ayanitqantech/JARVIS-MOBILE`
- **Declared baseline `main` commit:** `42208e5e9b94bb459199fe4c8b3334de6628946d` *(unverifiable inside this workspace — `.git` and `gh` CLI are absent)*
- **Patch artifact:** `JARVIS_WEB_SEARCH_INTEGRATION.patch`
- **Patch size:** `54945` bytes (`1448` lines)
- **Patch SHA-256:** `b2281cf1524182b52560459e41483eebf2f902b76fb3ccc7cd4e612c3fe3348b`
- **Round-trip verification:** `git apply --check` + `git apply` passed — **12/12 files matched SHA-256 exactly**

## Files Included (12 Total)

### New Files (3)

| Path | Lines | SHA-256 | Purpose |
| --- | ---: | --- | --- |
| `src/services/agents/bootstrapAgents.ts` | 47 | `e66328f2e0d5fea007df2ae6099c93dda4da6c524bae73cce07783f2835428a` | Idempotent `ensureDefaultAgentsRegistered()` registering `net.web_search` once per registry |
| `src/components/agents/WebSearchSourcesCard.tsx` | 136 | `2bdf0ed76b559549d1ac6ad9f245c002d4f0e7c286d3de23877b7ad981de2c5a` | Compact mobile-safe source/attribution card using `sanitizeAgentSourceUrl()` + `openExternalUrl()` |
| `tests/webSearchIntegration.test.ts` | 358 | `e76e573c01904c9df3ebd983a2a3440fd87f9554698cb804bf068420a69bff8a` | 7 integration tests covering singleton registration, intent detection, orchestrator execution, `local_gate` ordering, local `agentMeta` persistence & sanitization, and Firestore/UI safety |

### Modified Files (9)

| Path | Lines | SHA-256 | Change Summary |
| --- | ---: | --- | --- |
| `src/services/agents/agentOrchestrator.ts` | 1044 | `d4208dc21464389b20363323b1be9712f9c72a95e877462b892c5489f1530af6` | Default singleton orchestrator creates in-memory UID-isolated `AgentCacheStore({ maxEntries: 100 })` and lazily calls `ensureDefaultAgentsRegistered()` |
| `src/services/neural/requestClassifier.ts` | 324 | `9de09ce41826877ec681ad7db419120b7d60ff82c290591eda4eb5f16c2e1097` | Adds conservative EN/BN `detectWebSearchIntent()` supporting `/search`, `/web`, `/lookup` and explicit search phrases |
| `src/services/neural/types.ts` | 115 | `f59b38b13b1802afe7baa92f29faee19d8f8e493a03dbb81ca5d2016f7ef1efc` | Adds `NeuralAgentStatusUpdate` and optional `enableAutoWebSearch` / `onAgentStatus` on `NeuralExecuteInput` |
| `src/services/neural/neuralController.ts` | 923 | `91ff05187e3122c7c9a27d6856f4562bb754bc5223cc7ab7abbd5deb0d17a84d` | Runs `net.web_search` via `getDefaultAgentOrchestrator()` strictly after `local_gate` and explicit `agentRequest`; synthesizes `<UNTRUSTED_EXTERNAL_DATA>` through active mode with honest fallback on failure/empty matches |
| `src/services/chatRepository.ts` | 461 | `c2dbb79181e0584cbffbcef1497e443663e2a1b00f03f014d5e854d0357134f0` | Forwards `enableAutoWebSearch`, `onAgentStatus`, `blocked`, `agentResult`, and `agentMeta` |
| `src/services/storage/sqliteStore.ts` | 668 | `11cbdea496f6818e6694c9eed8c35351143c377cf7f2f4e9c423958929cc686e` | Adds `sanitizeLoadedAgentMeta()`; persists & restores validated `agentMeta` inside local `messages.meta_json` (SQLite + IndexedDB/memory fallback) |
| `src/types/jarvis.ts` | 909 | `9bbab6bed3c4031eafa7f63b1ed8c3b84561972836bf5682c6e403c26f66b7b5` | Adds optional local-only `agentMeta?: AgentMetaJsonPayload` to `ChatMessage` |
| `src/App.tsx` | 1917 | `1c353d23526339bc184ae27bb08bdbf6dc6967fe70168bb8a21db1881cfea209` | Tracks `agentStatus`, labels `local_agent` as `"JARVIS Web Search"`, attaches `agentMeta` for local persistence only, passes `agentStatus` to `ChatWorkspace` |
| `src/components/ChatWorkspace.tsx` | 1323 | `d5321d948bdf23117aea5856625eae75a338746518c97723cfdb7cbcc345aef6` | Displays `"Searching sources..."` / `"Summarizing search results..."` and renders `WebSearchSourcesCard` for `web_search` messages |

## Prior Patch Integrity Check (Unchanged)

| Patch | SHA-256 |
| --- | --- |
| `JARVIS_PHASE_1.patch` | `d458ba80cd4119fa87bba7c2dbd798651402d30f1bce21044e1111b67134cf81` |
| `JARVIS_PHASE_2.patch` | `e54e456cd3601fd4662de5cabdf676651da6bd4544350388e9673b6b5ffa903d` |
| `JARVIS_PHASE_3.patch` | `094bc1c5cc58c4bad4b215bb4b2040cef2755a6742de8a2de8e66107dc5446b0` |

## Explicitly Untouched

- `src/services/userDataRepository.ts` (Firestore writes remain strictly the 7 allowed keys)
- `firestore.rules`
- `android/app/src/main/AndroidManifest.xml`
- All Phase 3 `src/services/agents/searchProviders/*` adapters and `src/services/agents/agents/webSearchAgent.ts`
