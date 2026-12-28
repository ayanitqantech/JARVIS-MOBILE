# JARVIS Mobile — Built-in Knowledge System Architecture Audit (Phase 0)

**Date:** 2026-12-28  
**Repository:** `JARVIS-MOBILE` (`com.ayanitqantech.jarvis`)  
**Scope:** Read-only repository audit prior to implementing the permanent, offline-accessible Compact Built-in Knowledge System.

---

## 1. Existing Project Structure & Knowledge-Related Modules

| Module / Path | Current Role | Reuse / Extension Strategy |
| :--- | :--- | :--- |
| `src/services/storage/sqliteStore.ts` | Capacitor SQLite (`@capacitor-community/sqlite` `8.1.1`) + web IndexedDB fallback (`jarvis_mobile_local_v1`, DB v1). Tables: `conversations`, `messages`, `kv_settings`, `saved_items`, `sync_queue`, `knowledge_cache`. | **Do NOT mix** built-in knowledge into `knowledge_cache` (which is mutable & cleared by "Clear Cache"). Keep built-in knowledge in a separate, permanent, read-only package under `public/knowledge/builtin/`. |
| `src/services/knowledge/knowledgeCache.ts` | UID-isolated, TTL-based offline cache for live search results (`maxEntries: 300`, `maxBytes: 2 MiB`). Pure-JS dual FNV-1a fingerprinting. | Reuse as `LocalKnowledgeProvider` inside the new Knowledge Gateway abstraction. Zero duplication. |
| `src/services/knowledge/ragPipeline.ts` | Intent classifier (`classifyKnowledgeIntent`), Bengali/English detector (`detectQueryLanguage`), ranker, `<UNTRUSTED_EXTERNAL_DATA>` fence escaper, and synthesis directive builder. | Reuse language detection, tokenization, and intent classification signals inside the new Knowledge Router & Context Builder. |
| `src/services/knowledge/searchProviderSettings.ts` | Non-secret search provider catalog & BYOK key settings (`localStorage` prefs + `secureKeyStorage.ts`). | Leave untouched. |
| `src/services/knowledge/searchQuotaClient.ts` | Client wrapper for Worker `GET /search/usage` and `POST /search`. | Leave untouched. |
| `src/services/agents/agentOrchestrator.ts` & `agents/webSearchAgent.ts` | Single orchestrator executing `net.web_search` (Firecrawl, Tavily, Exa, SearXNG, Wikimedia, DuckDuckGo). | Preserve untouched. Wrap via `LiveWebSearchProvider` interface in the Knowledge Gateway. |
| `src/services/neural/neuralController.ts` | Central chat execution pipeline (`executeNeuralRequest`) managing permission gates, Web Search (`1c`), memory retrieval (`2`), privacy filtering (`3`), Managed AI (`3b`), and Personal BYOK (`4–5`). | **Minimal integration point:** Insert Built-in Knowledge lookup strictly after `local_gate` / explicit `agentRequest` and alongside Web Search fallback/routing, feeding token-aware fenced context into **both** Managed AI and Personal BYOK paths. |
| `src/services/neural/privacyFilter.ts` | Minimizes outbound chat history/memories and strips secrets/PII before calling AI providers. | Keep untouched; built-in knowledge context is appended separately as passive reference material. |
| `src/services/providers/systemPromptBuilder.ts` | Constructs JARVIS system instruction with identity marker, language rule, and personalization. | Keep untouched; preserve official identity rules unconditionally. |
| `src/services/providers/universalModelRegistry.ts` & `src/types/jarvis.ts` | `UniversalModelRecord` exposes `contextWindow?: number` and `maxOutputTokens?: number`; `ManagedUsageLimitsConfig` exposes `maxInputChars: number`. | Reuse model/provider metadata dynamically in the Token-Aware Context Builder (never hardcode one model's limit). |
| `src/components/SettingsView.tsx` & `src/components/settings/SearchKnowledgePanel.tsx` | Existing `Search & Knowledge` settings tab (`section === "knowledge_search"`). | Add a compact `BuiltInKnowledgeSection` card directly inside `SearchKnowledgePanel.tsx`. Zero new screens. |

---

## 2. Android / Capacitor Packaging & Runtime Constraints

- **Web bundle flow (`capacitor.config.ts`, `vite.config.ts`):**
  - Vite serves `public/` in dev and copies `public/` → `dist/` during `vite build`.
  - `npm run cap:sync` runs `vite build --mode android && npx cap sync android`, copying `dist/` into `android/app/src/main/assets/public/` (currently **8.4 MB**).
  - Android WebView runs under `https://localhost` (`androidScheme: "https"`, `allowMixedContent: false`, `usesCleartextTraffic="false"`).
- **Build & compression tooling available in this environment:**
  - Node.js `v22.24.0` with native `node:zlib` (`zstdCompressSync`, `brotliCompressSync`, `gzipSync`).
  - Python `3` with `sqlite3 3.40.1` (**FTS5 enabled**).
  - Native `DecompressionStream("gzip")` supported in Android WebView / Chromium & modern browsers without adding any WASM or JS decompressor dependency.
- **No unnecessary dependencies:** Zero new npm packages required.

---

## 3. Architectural Decision: Dual Output Artifact (SQLite FTS5 + Lazy Gzip Shards)

Because Capacitor WebView does **not** ship a WASM SQLite reader for arbitrary bundled `.sqlite` assets (and `@capacitor-community/sqlite` requires copying prebuilt DBs from native `assets/public/databases/` via separate native plugin configuration), we adopt the **smallest safe, zero-dependency, offline-from-first-launch** design:

1. **Offline Ingestion Pipeline (`scripts/builtin-knowledge/`)** — completely separate from Android runtime code:
   - Fetches real, open-license datasets (English & Bengali Wikipedia `CC BY-SA 4.0`, Wikidata `CC0 1.0`).
   - Streams/normalizes/deduplicates JSON/JSONL/CSV/XML/TXT/MD/SQLite inputs.
   - Outputs **both**:
     - `public/knowledge/builtin/builtin_knowledge.sqlite` — real SQLite 3.40.1 DB with `VACUUM`, `documents`, `structured_facts`, `chunks`, `sources`, `datasets`, and **`chunks_fts` (FTS5)**.
     - `public/knowledge/builtin/manifest.json` + lazy per-category compressed shards `public/knowledge/builtin/shards/<category>.json.gz` (plus tiny SHA-256 checksums for every artifact).
2. **Runtime Storage & Retrieval (`src/services/knowledge/builtin/`):**
   - Permanently bundled inside the app (`public/` → `dist/` → `android/app/src/main/assets/public/knowledge/builtin/`).
   - **Never** stored in temporary `knowledge_cache` — clearing cache never touches Built-in Knowledge.
   - Lazy-loads **only** the category shard(s) relevant to the query (low RAM on budget Android devices; never loads the full database into memory at startup).
   - Uses WebView-native `DecompressionStream("gzip")` (with transparent fallback in Node tests using `node:zlib`).
   - Verifies SHA-256 checksums via Web Crypto `crypto.subtle.digest` with a pure-JS SHA-256 fallback.
   - Preserves zero-regression isolation from Firestore, Cloudflare Workers, AI providers, and Web Search.

---

## 4. Risks & Safeguards

| Risk | Safeguard |
| :--- | :--- |
| Prompt injection via dataset text | Escape `<UNTRUSTED_BUILTIN_KNOWLEDGE>` delimiters, strip control chars, explicitly instruct model to treat content as passive reference material. |
| Stale built-in facts presented as live news | Temporal router routes live weather, breaking news, prices, and current officeholders to Live Web Search first; built-in entries carry exact `revisionTimestamp` & `coverageDate`. |
| Token budget overflow on small-context models | Conservative multilingual token estimator (`~1.5 chars/token` for Bengali script, `~4 chars/token` for Latin), reads `contextWindow` / `maxInputChars` metadata when present, hard cap + deduplication. |
| Missing/corrupted dataset file | Graceful degradation (`status: "corrupted" | "missing"`), zero crash, transparent fallback to existing chat/Web Search flow. |
| Copyright/licensing risk | Only `CC BY-SA 4.0` (Wikimedia/Wikipedia with attribution) and `CC0 1.0` (Wikidata structured facts) are included. No copyrighted news articles are copied or fabricated. |
