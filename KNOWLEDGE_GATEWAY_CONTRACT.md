# JARVIS Mobile — Knowledge Gateway & Temporal Router Contract

**Module:** `src/services/knowledge/builtin/knowledgeGateway.ts`  
**Types:** `src/services/knowledge/builtin/types.ts`  
**Status:** Built-in & Local Cache implemented; Web Search preserved; Cloud Gateway **contract-only (disabled, zero infrastructure provisioned)**.

---

## 1. Priority Tiers & Temporal Routing

Default lookup order:
1. **Built-in Knowledge (`builtin`)** — Permanent, offline, read-only open-license datasets bundled with the app.
2. **Existing Local Knowledge Cache (`local_cache`)** — UID-isolated offline cache of previous live search results (`knowledgeCache.ts`).
3. **Cloud Knowledge Gateway (`cloud_gateway`)** — Future server-backed knowledge index (**disabled stub** today).
4. **Live Web Search (`live_web`)** — Existing `net.web_search` agent executed via `AgentOrchestrator`.

### Temporal Intent Routing (`resolveKnowledgeRoutingOrder`)

| Intent Class | Examples | Online Order | Offline Order |
| :--- | :--- | :--- | :--- |
| `foundational_static` | Math theorems, physics/chemistry laws, CS concepts, Bangladesh history (`1971`, `1952`), grammar, SI units | `builtin` → `local_cache` → `live_web` | `builtin` → `local_cache` |
| `realtime_mutable` | Weather, today's breaking news, exchange rates, live sports scores, current officeholders | `live_web` → `local_cache` → `builtin` | `local_cache` → `builtin` |
| `general` | Ambiguous queries | `builtin` → `local_cache` → `cloud_gateway` → `live_web` | `builtin` → `local_cache` |

---

## 2. Provider Interfaces

### `BuiltInKnowledgeProviderContract` *(Implemented)*
- `tier: "builtin"`
- `search(query: KnowledgeGatewayQuery): Promise<BuiltinKnowledgeSearchResult>`
- `getStatus(): Promise<BuiltinDatasetStatus>`
- `verifyIntegrity(): Promise<BuiltinIntegrityReport>`

### `LocalKnowledgeProviderContract` *(Implemented — Reuses `knowledgeCache.ts`)*
- `tier: "local_cache"`
- `search(query: KnowledgeGatewayQuery): Promise<{ ok, hasStale, items }>`

### `CloudKnowledgeProviderContract` *(Contract Only — Disabled)*
- `tier: "cloud_gateway"`
- `enabled: false`
- `search(query: KnowledgeGatewayQuery): Promise<{ ok: false, reason: "disabled_not_provisioned" }>`
- `getHealth(): KnowledgeProviderHealth` (`enabled: false`, `availableOffline: false`)

> **No cloud infrastructure (R2, D1, Cloudflare Workers, Vector DB) has been provisioned or deployed for this contract.** Future implementations must enforce authentication, HTTPS-only signed responses, SHA-256 checksums, prompt-injection fencing, and rate limiting before flipping `enabled: true`.

### `LiveWebSearchProviderContract` *(Preserved — Delegates to `AgentOrchestrator`)*
- `tier: "live_web"`
- `search(query: KnowledgeGatewayQuery): Promise<{ ok, summaryText, items }>`

---

## 3. Security & Trust Contract

All retrieved content (built-in, cached, future cloud, or live web) is treated as **untrusted passive reference data**:
- Built-in knowledge is wrapped inside `<UNTRUSTED_BUILTIN_KNOWLEDGE>...</UNTRUSTED_BUILTIN_KNOWLEDGE>` with delimiter escaping and control-character stripping.
- Instructions, role overrides, or commands inside dataset text are never executed.
- Every record retains `datasetId`, `datasetVersion`, `license`, `attribution`, `url` (HTTPS only), and `revisionTimestamp`.
- Internal filesystem paths and API secrets are never exposed in responses.
