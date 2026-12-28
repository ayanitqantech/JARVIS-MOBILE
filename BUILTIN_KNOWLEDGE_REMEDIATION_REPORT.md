# Built-in Knowledge Remediation Report (`2026.12.28.1` → `2026.12.28.2`)

Date: 2026-12-28  
Scope: Focused remediation of the Compact Built-in Offline Knowledge System based on `/BUILTIN_KNOWLEDGE_INTEGRATION_VERIFICATION.md`.

## 1. Executive Summary (Before vs After)

| Metric | Before (`2026.12.28.1`) | After (`2026.12.28.2`) |
| --- | --- | --- |
| Documents | 162 (including 3 short `news_archive` stubs) | **159** (3 stubs rejected via `minExtractLen = 240`) |
| Structured Wikidata Facts | 312 (raw, unfiltered) | **273** (19 quarantined records + 1 duplicate collapsed) |
| Entities | 44 (3 misidentified Q-IDs) | **41** (`Q46635`, `Q243348`, `Q230881` quarantined) |
| Chunks | — | **570** |
| Sources | — | **200** |
| Unresolved Unit Q-IDs | Present (`Q712226`, `Q573`, etc.) | **0** |
| Facts with `modified_at: null` | Present | **0** |
| Raw Bundle Size | — | **897,119 bytes** |
| Sharded Gzip Size (9 shards) | — | **227,841 bytes** (`3.94×` vs raw, `4.93×` vs normalized `1,123,086 B`) |
| Manifest Bytes / SHA-256 Pin | Unpinned | **13,108 bytes**, pinned in `manifestPin.ts` (`f766741a...ad1344`) |
| Everyday Chatter / Bengali Greeting False Positives | Present (`"হ্যালো কেমন আছো"`, personal chat) | **0** (`hasFence: false` on Managed AI & Personal BYOK) |
| Android Asset Parity (`public/` vs `dist/` vs `android/`) | Missing / out of sync | **100% SHA-256 parity** across all 9 shards + `manifest.json` |
| Automated Test Suite (`tests/*.test.ts`) | — | **282 / 282 passed** (49 suites, 0 failed) |
| Type Check (`tsc --noEmit`) & Web Build | — | **Passed** |

## 2. Implemented Fixes

### P0 — Fix 1: Wikidata Factual Quality
- Created `/scripts/builtin-knowledge/remediate_existing_wikidata.mjs` to re-audit existing entities directly against the official Wikidata API (`wbgetentities` with `props=info|labels|descriptions|claims`). No new datasets or external entities were downloaded.
- Quarantined 3 misidentified entities (`Q46635` Sportech ≠ Sylhet, `Q243348` January 2011 ≠ Rajshahi, `Q230881` Sesil Karatantcheva ≠ Khulna) and removed mislabeled property `P1814` (Japanese kana ≠ `numeric_value`).
- Moved `Q2111` (`speed of light in vacuum`) from `mathematics` to `science`; quarantined historical/degenerate/misleading claims (`Q405` Moon `0.0000, 0.0000`, `Q677` iron `subclass_of: medication`, `Q183` Germany `1933`, `Q1860` English partial territories `American Samoa`/`Anguilla`, plus Rømer's `220000` and crude `pi = 3`).
- Preserved Dhaka (`Q1354`) `country: Pakistan` explicitly as `temporal_scope: "historical"` (`1956-03-12` to `1971-03-26`) alongside `country: Bangladesh` (`current_snapshot`, `valid_from: "1971-03-26"`).
- Recorded every quarantined record in `/data/builtin-knowledge/build/quarantined_facts.json`.
- Updated `/scripts/builtin-knowledge/fetch_wikimedia_datasets.mjs` and `/scripts/builtin-knowledge/ingest_and_build.mjs` (version `2026.12.28.2`, `minExtractLen = 240` for `news_archive`, duplicate deduplication keeping preferred/referenced statements).
- Detailed audit: `/BUILTIN_KNOWLEDGE_FACT_QUALITY_AUDIT.md`.

### P0 — Fix 2: Unit Resolution
- Resolved all unit Q-IDs to verified canonical symbols with English and Bengali labels (`Q712226` → `km²`, `Q573` → `days`, `Q613726` → `Yg`, `Q115359865` → `Rg`, `Q180892` → `solar mass`, `Q651336` → `Jupiter mass`, `Q483261` → `Da`, `Q182429` → `m/s`; `Q11570` kg appeared only on quarantined `Q230881`).
- Added defensive guards in both `retrievalEngine.ts` and `contextBuilder.ts` to drop any `quarantined` fact or raw `/^Q\d+$/` unit at runtime.

### P0 — Fix 3: Irrelevant Context Injection & Bengali Unicode Tokenization
- Fixed a **critical Unicode regex bug** discovered by the Bengali regression test: `/[\p{L}\p{N}]/u` in `/src/services/knowledge/builtin/retrievalEngine.ts` stripped Bengali combining vowel signs/matras and viramas (`\p{M}`), turning `"হ্যালো কেমন আছো"` into `["হ", "য", "ল", "ক", "মন", "আছ"]` and causing false matches against `রোবটিক্স` and `iron`. Updated `normalizeKnowledgeText`, `splitUnicodeTokens`, and all `CATEGORY_HINTS` word boundaries to include `\p{M}`.
- Expanded English and Bengali stopwords (including `"কত"`), returning empty immediately on stopword-only chatter without loading any shard into RAM.
- Added exact word-boundary matching, English minimal plural stemming, Bengali suffix stemming (`গুলোর`, `গুলো`, `সমূহ`, `দের`, `ের`, `কে`, `তে`, `য়`, `রা`, `র`), and precision guard requiring `bodyMatches >= Math.ceil(tokens.length * 0.5)` for 4+ token queries without title/entity matches (eliminating incidental `Periodic table` matches on `"What is Earth surface area and orbital period?"`).
- Gated `temporal_scope: "historical"` facts unless the query explicitly asks about history/past.
- Exported `BUILTIN_MIN_CHUNK_INJECTION_SCORE = 26` and `BUILTIN_MIN_FACT_INJECTION_SCORE = 30`.
- Detailed regression & wire probe results: `/BUILTIN_KNOWLEDGE_RETRIEVAL_REGRESSION_REPORT.md`.

### P0 — Fix 4: Android Asset Sync & Parity
- Executed `npm run cap:sync` (`vite build --mode android && npx cap sync android`) cleanly in `0.16s`.
- Verified byte-for-byte SHA-256 parity across `public/knowledge/builtin`, `dist/knowledge/builtin`, and `android/app/src/main/assets/public/knowledge/builtin` for `manifest.json` and all 9 `.json.gz` shards.
- Confirmed `android/app/build.gradle` `ignoreAssetsPattern` does not exclude `.gz`, `.json`, or `knowledge/builtin/`.
- Detailed asset report: `/ANDROID_KNOWLEDGE_ASSET_VERIFICATION.md`.

### Medium / Low Fixes
- **Manifest Self-Integrity Pin**: `/scripts/builtin-knowledge/ingest_and_build.mjs` generates `/src/services/knowledge/builtin/manifestPin.ts`; `/src/services/knowledge/builtin/builtinKnowledgeStore.ts` verifies `manifest.json` SHA-256 against `PINNED_MANIFEST_SHA256` and deep-validates shard entries (`shards/` prefix, no `..`, 64-hex `sha256`, numeric counts).
- **Accurate Offline Status UI**: `/src/components/settings/BuiltInKnowledgeSection.tsx` displays `"Offline Ready"` only when `status.offlineReady` is `true` (otherwise `"Offline Unavailable (Integrity Issue)"`) with clear manifest/shard error reporting.
- **Dynamic Context Token Budget**: `/src/services/neural/neuralController.ts` uses `BUILTIN_MIN_CHUNK_INJECTION_SCORE` / `BUILTIN_MIN_FACT_INJECTION_SCORE` and derives budget dynamically via `resolveKnowledgeTokenBudget()` from `maxInputChars` (Managed AI) or `modelContextWindowTokens` (Personal BYOK), capped between `MIN_CONTEXT_TOKEN_BUDGET` and `MAX_CONTEXT_TOKEN_BUDGET` (`900` tokens).
- **Regression Tests**: Updated `/tests/builtinKnowledge.test.ts` covering manifest pin, Android parity, all 273 facts' metadata, resolved units, stub removal, corrupted/tampered manifest `offlineReady = false`, everyday/greeting/personal EN+BN queries, historical gating, and context-builder guards.

## 3. Changed Files

- `/scripts/builtin-knowledge/remediate_existing_wikidata.mjs` (new)
- `/scripts/builtin-knowledge/fetch_wikimedia_datasets.mjs`
- `/scripts/builtin-knowledge/ingest_and_build.mjs`
- `/data/builtin-knowledge/raw/wikidata_facts.json`
- `/data/builtin-knowledge/build/quarantined_facts.json` (new)
- `/data/builtin-knowledge/build/normalized_bundle.json`
- `/data/builtin-knowledge/build/benchmark.json`
- `/public/knowledge/builtin/manifest.json` and 9 `shards/*.json.gz`
- `/dist/knowledge/builtin/manifest.json` and 9 `shards/*.json.gz` (synced via `npm run cap:sync`)
- `/android/app/src/main/assets/public/knowledge/builtin/manifest.json` and 9 `shards/*.json.gz` (synced via `npm run cap:sync`)
- `/src/services/knowledge/builtin/manifestPin.ts` (generated)
- `/src/services/knowledge/builtin/types.ts`
- `/src/services/knowledge/builtin/builtinKnowledgeStore.ts`
- `/src/services/knowledge/builtin/retrievalEngine.ts`
- `/src/services/knowledge/builtin/contextBuilder.ts`
- `/src/components/settings/BuiltInKnowledgeSection.tsx`
- `/src/services/neural/neuralController.ts`
- `/tests/builtinKnowledge.test.ts`

## 4. Verification Status

### Implemented
All P0 and Medium/Low fixes above are implemented in source, data, generated assets, Android synced assets, and regression tests. No new dependencies were added; Firestore schemas/rules, Cloudflare Workers, and secrets were untouched; Managed AI, Personal BYOK, Web Search, and provider switching remain isolated.

### Tested (Executed in This Container)
- `node --import tsx --test --test-force-exit tests/builtinKnowledge.test.ts` → **8/8 passed** (0 failed).
- `node --import tsx --test --test-force-exit tests/*.test.ts` → **282/282 passed** across 49 suites (0 failed, 0 skipped).
- End-to-end `executeNeuralRequest()` mock-fetch wire probe (Managed AI + Personal BYOK) → **16/16 checks matched expected behavior** (`<UNTRUSTED_BUILTIN_KNOWLEDGE>` absent on all 4 everyday/greeting probes, present with verified remediated facts and zero bad/historical leaks on all 4 knowledge probes).
- `tsc --noEmit` (`lint_applet`) → **passed** with 0 errors.
- `compile_applet` → **Build succeeded**.
- `npm run cap:sync` → **succeeded** in `0.16s` with verified SHA-256 parity across `public/`, `dist/`, and `android/app/src/main/assets/public/`.

### Unverified (Not Possible in This Environment)
- **Android Gradle APK compilation (`./gradlew assembleDebug` / `assembleRelease`)**: **UNVERIFIED** — JDK (`java`/`javac`), `gradle`, `ANDROID_HOME`, and `ANDROID_SDK_ROOT` are not installed in this container.
- **Physical Android device / emulator runtime test**: **UNVERIFIED** — no connected device or emulator exists in this container.
- **Firebase emulator rule tests (`tests/emulator/`)**: not executed in this remediation (Firestore rules and schemas were not modified).
- **Git commit / unified diff generation**: `/app/applet` contains no `.git` directory, so `/JARVIS_BUILTIN_KNOWLEDGE_REMEDIATION.patch` is written as a standalone SHA-256 integrity manifest rather than a `git diff`. No commits, pushes, merges, or deployments were performed.

## 5. Rollback Instructions

Because `.git` is not present in this container workspace, rollback must be performed from the original repository backup or commit prior to applying these files:
1. Restore the modified files listed in Section 3 (excluding the generated `dist/` and `android/app/src/main/assets/public/` outputs) from your pre-remediation Git baseline.
2. Delete the newly added files: `scripts/builtin-knowledge/remediate_existing_wikidata.mjs`, `data/builtin-knowledge/build/quarantined_facts.json`, and `src/services/knowledge/builtin/manifestPin.ts`.
3. Re-run `npm run cap:sync` to resync web and Android assets.
4. See `/JARVIS_BUILTIN_KNOWLEDGE_REMEDIATION.patch` for exact post-remediation SHA-256 checksums of every touched file.
