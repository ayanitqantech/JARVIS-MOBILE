# Built-in Offline Knowledge System — Read-Only Integration Verification

**Dataset Version:** `2026.12.28.1`  
**Audit Mode:** Strictly READ-ONLY (no source files, datasets, configs, or tests modified; no commits, pushes, merges, or deployments performed; no fixes applied).  
**Physical Android Device Testing:** **NOT PERFORMED.** Do not treat web/Node verification as physical Android device verification.

## Executive Verdict

**PARTIAL / NEEDS FIXES BEFORE ANDROID RELEASE.**

The Compact Built-in Offline Knowledge System is wired cleanly into the runtime pipeline (both **Managed AI** and **Personal BYOK**), passes all 83 targeted tests, `tsc --noEmit`, and production Vite compilation, enforces the 3-shard RAM LRU cap, escapes prompt-injection fence breakouts, and passes 9/9 SHA-256 manifest checks in `public/` and `dist/`.

However, **four HIGH-severity issues** and several **MEDIUM/LOW issues** were empirically confirmed:

1. **Android runtime assets are missing all 9 shards** (`android/app/src/main/assets/public/knowledge/builtin` does not exist because Capacitor sync has not been run).
2. **Stale / historical Wikidata values without rank or date qualifiers** reach the live LLM prompt verbatim (e.g., Bangladesh `population: 49537147` and `50953503`, Earth `7000000`/`50000000`, US `3929214`/`5308483`, Dhaka `country: Pakistan`, speed of light `220000`, pi `3`), and **all 312/312 facts have `modified: null`**.
3. **40 Wikidata facts leak raw Q-ID unit codes** (10 unique IDs including `Q712226` and `Q573`) straight into outgoing LLM prompts.
4. **Substring matching without word boundaries causes false-positive context injection** on irrelevant everyday messages in both Managed AI and Personal BYOK (e.g., `"I want to go home now"` injects `Trigonometry` + Gold mass; `"I had a bad day at work"` injects `Computer network`).

---

## 14-Point Verification Summary

| # | Check | Status | Evidence |
|---|---|---|---|
| 1 | All 9 shards exist in runtime assets | **PARTIAL** | Present in `public/knowledge/builtin/shards/` (9/9) and `dist/knowledge/builtin/shards/` (9/9). **MISSING** in `android/app/src/main/assets/public/knowledge/builtin/` (`exists: false`). |
| 2 | `manifest.json` correctly references every shard | **PASS** | `public/` & `dist/`: `shardCount: 9`, `diskShardCount: 9`, `extraFiles: []`, `missingFiles: []`. Manifest size: `13,315 B`, SHA-256: `91a4b25fd0e1a25f1a1e0a4422cb15675d926cee5f7fd231db1b63a54ba7581d`. |
| 3 | SHA-256 checksums match packaged files | **PASS** | All 9/9 shards in both `public/` and `dist/` match `manifest.json` SHA-256 and `compressedBytes` (`totalShardBytes: 221,626`, `totalPackagedBytes: 234,941`, `mismatches: []`). *(Informational: `verifyAllShards()` does not verify a self-hash/signature for `manifest.json` itself.)* |
| 4 | Lazy loading & 3-shard RAM LRU limit | **PASS** | Loading all 9 shards sequentially via `BuiltinKnowledgeStore` recorded `[["mathematics",1],["science",2],["computer_science",3],["ai_technology",3],["bangladesh",3],["world",3],["language",3],["education",3],["news_archive",3]]` (`LRU_MAX: 3`). |
| 5 | Bengali, English, and mixed-language retrieval | **PASS** (with quality caveats) | EN (`"Explain Bangladesh Liberation War of 1971"` → top `Bangladesh Liberation War`, score 89), BN (`"বাংলাদেশের রাজধানী ও ভাষা আন্দোলন সম্পর্কে বলো"` → top `বাংলা ভাষা আন্দোলন`, score 85), Mixed (`"Dhaka শহর এবং Pythagorean theorem কী?"` → top `Pythagorean theorem`, score 48 + `Q1354` fact). Retrieval relevance suffers from substring matching (see Issue #4). |
| 6 | Structured Wikidata fact retrieval | **PARTIAL** | `getRelatedFacts("Q902")` returns 12 CC0 facts including `capital: Dhaka`, `currency: Bangladeshi taka`, `inception_date: 1971-03-26`, **but** includes stale historical `population` values (`49537147`, `50953503`), raw unit `Q712226`, and `modified: null`. `Q1354` (Dhaka) includes historical `country: Pakistan` alongside `country: Bangladesh`. |
| 7 | Token-aware context construction & untrusted-content fencing | **PASS** (budget integration partial) | Output wrapped in `<UNTRUSTED_BUILTIN_KNOWLEDGE>...</UNTRUSTED_BUILTIN_KNOWLEDGE>`. Injected `</UNTRUSTED_BUILTIN_KNOWLEDGE>` and `<UNTRUSTED_EXTERNAL_DATA>` tags were neutralized to `[redacted-fence]` (only 1 real closing tag remained). Conservative Bengali token estimate: `33` tokens for `52` chars (~1.58 chars/token). *(See Issue #8: `neuralController.ts` hardcodes `maxKnowledgeTokens: 700`.)* |
| 8 | Connected to existing AI response pipeline | **PASS** | `src/services/neural/neuralController.ts` imports and invokes `searchKnowledge()` (line 633) and `buildBuiltinKnowledgeContext()` (line 648), appending `builtinKnowledgeDirective` to both Managed AI (line 688) and Personal BYOK (line 1058) system instructions. *(See Issue #10: skipped if `classification.type !== "chat"` or `promptText.length < 6`.)* |
| 9 | Retrieved knowledge reaches final LLM request | **PASS** (data-quality defects leak too) | End-to-end `executeNeuralRequest()` wire capture confirmed `<UNTRUSTED_BUILTIN_KNOWLEDGE>` reaches the HTTP JSON `messages[system]` payload on **both** Managed AI (`en_bangladesh_pop`, `bn_bangladesh`, `mixed_dhaka`, `en_earth`) and Personal BYOK (`byok_en_bd_pop`, `byok_bn_bangladesh`). Confirmed defects also reach the wire verbatim: `49537147` (both modes), `Q712226` & `Q573` & `Periodic table` (Managed `en_earth`). |
| 10 | Empty/irrelevant/real-time queries do not inject misleading context | **FAIL** | Empty/nonsense (`"zxqvwkj plmnbvcx"`), greeting (`"hello how are you today"`), and real-time weather (`"What is today's weather in Dhaka?"`) correctly did **not** inject (`hasFence: false`). **However**, `"I want to go home now"` injected `Trigonometry` (+ `Q897` Gold mass fact) on **both** Managed AI and Personal BYOK (`hasFence: true`, `hasTrigonometry: true`), and `"I had a bad day at work"` injected `Computer network` (`hasFence: true`, `hasComputerNetwork: true`). |
| 11 | BYOK, Managed AI, Web Search & provider switching unaffected | **PASS** | 83/83 tests passed across `builtinKnowledge`, `knowledgeSystem`, `webSearchIntegration`, `webSearchAgent`, `chatProviderRouting`, `dualModeManagedAi`, `masterRoutingAndApi`, and `webSearchToggle`. Managed/BYOK isolation intact. |
| 12 | Settings → Search & Knowledge status & integrity controls | **PARTIAL** | `SettingsView.tsx:544` mounts `SearchKnowledgePanel`, which mounts `BuiltInKnowledgeSection` (line 265) with Verify button, document/fact/size/language metrics, category counts, and SHA-256 verification status. **Defects**: `getDatasetStatus()` returns `offlineReady: true` even when integrity verification fails (`CORRUPT_SIM: statusState="corrupted", statusOfflineReady=true`), and `BuiltInKnowledgeSection.tsx:143` unconditionally renders `"· Offline Ready"`. |
| 13 | Meaningful coverage across all 9 categories | **PARTIAL** | All 9 categories contain EN + BN articles (162 total: 103 EN / 59 BN; 573 chunks; 312 facts; `221,626 B` gzip / `1,032,963 B` uncompressed). `news_archive` has 0 Wikidata facts and 3 short stub articles (<200 chars). |
| 14 | Missing, duplicated, low-quality, or miscategorized records | **CONFIRMED ISSUES** | 0 duplicate titles, 0 duplicate content hashes, 0 disambiguation pages. Confirmed: 3 stubs in `news_archive` (49, 168, 197 chars), 1 short list doc in `bangladesh` (270 chars), `Q2111` (speed of light) miscategorized in `mathematics`, `Earth` doc in `world` vs `Q2` facts in `science`, missing BN counterpart `বাংলাদেশের শিক্ষা`, 20 historical/unqualified `population` facts, 2 flawed/historical constant facts (`220000`, `3`), 40 raw Q-ID unit facts, 312 `modified: null` facts. |

---

## Category-by-Category Coverage Report

Source: `public/knowledge/builtin/manifest.json` and all 9 gzipped shards (verified identically in `dist/knowledge/builtin/`).

| Category | EN Docs | BN Docs | Total Docs | Chunks | Wikidata Facts | Min Chars | Median Chars | Max Chars | Oldest Rev | Newest Rev | Packed Bytes (gz) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|
| `mathematics` | 12 | 8 | 20 | 59 | 13 | 495 | 1,345 | 3,597 | 2025-06-01 | 2026-12-27 | 22,181 |
| `science` | 15 | 8 | 23 | 90 | 85 | 416 | 2,203 | 6,068 | 2026-05-20 | 2026-12-28 | 37,864 |
| `computer_science` | 14 | 6 | 20 | 65 | 19 | 361 | 1,651 | 3,213 | 2024-03-14 | 2026-12-28 | 22,581 |
| `ai_technology` | 12 | 5 | 17 | 49 | 20 | 358 | 1,234 | 3,597 | 2026-06-28 | 2026-12-28 | 18,144 |
| `bangladesh` | 12 | 11 | 23 | 94 | 34 | 270 | 2,606 | 5,795 | 2026-03-16 | 2026-12-28 | 37,822 |
| `world` | 15 | 6 | 21 | 96 | 130 | 521 | 2,929 | 4,904 | 2026-09-03 | 2026-12-28 | 40,039 |
| `language` | 8 | 6 | 14 | 43 | 7 | 590 | 1,773 | 3,108 | 2025-05-08 | 2026-12-28 | 16,624 |
| `education` | 8 | 5 | 13 | 45 | 4 | 393 | 1,378 | 3,144 | 2024-03-14 | 2026-12-27 | 14,564 |
| `news_archive` | 7 | 4 | 11 | 32 | 0 | 49 | 1,933 | 3,340 | 2026-12-13 | 2026-12-28 | 11,807 |
| **Total** | **103** | **59** | **162** | **573** | **312** | **49** | — | **6,068** | **2024-03-14** | **2026-12-28** | **221,626** |

*Note: Plus `manifest.json` (`13,315 B`) = **`234,941 B` total packaged size**. Total uncompressed shard JSON = `1,032,963 B`.*  
*Duplicate titles across categories: `0`. Duplicate content hashes: `0`. Disambiguation pages (`"may refer to:"`): `0`.*

---

## Confirmed Issues (Not Fixed — Reported Only)

### HIGH Severity

1. **Missing Android Packaged Assets (`android/app/src/main/assets/public/knowledge/builtin`)**
   - Directory does not exist in the repository (`exists: false`).
   - Built-in knowledge works in `public/` and `dist/` web builds, but an Android APK built from current `android/app/src/main/assets/public/` will not contain any of the 9 shards or `manifest.json`.
   - Note: `capacitor.config.ts` uses `webDir: "dist"` and `androidScheme: "https"`, so Capacitor sync (`cap sync`) is required before Android builds. Physical Android device behavior remains **unverified**.

2. **Stale / Historical Wikidata Values Without Rank or Date Qualifiers (+ `modified: null` on all 312 facts)**
   - Every single structured fact (`312/312`) has `modified: null`, so `formatFactLine()` omits any timestamp.
   - Because Wikidata `preferred` rank and `P585` (`point_in_time`) qualifiers are not preserved, outdated or historical claims appear as current facts and were confirmed reaching the outgoing LLM request verbatim (`49537147` in both Managed AI and Personal BYOK):
     - `Q2` Earth `population`: `7000000`, `50000000`
     - `Q902` Bangladesh `population`: `49537147`, `50953503`
     - `Q1354` Dhaka `population`: `8906039`, `16800000`
     - `Q1354` Dhaka `country`: `Pakistan` listed alongside `Bangladesh` with no date range
     - `Q30` United States `population`: `3929214`, `5308483`
     - `Q668` India `population`: `449595489`, `458626687`
     - `Q148` China `population`: `1375198619`, `1332810869`
     - `Q17` Japan `population`: `125570246`, `126925843`
     - `Q145` United Kingdom `population`: `63181775`, `63705000`
     - `Q183` Germany `population`: `70945000`, `70943000`
     - `Q142` France `population`: `40681000`, `41067000`
     - `Q2111` Speed of light `numeric_value`: `220000` (`Q3674704`, Rømer's 1676 estimate) alongside `299792458` (`Q182429`)
     - `Q167` Pi `numeric_value`: rounded `3` alongside the 125-digit value

3. **40 Wikidata Facts Emit Unresolved Raw Q-ID Unit Codes**
   - **40 facts** use raw Wikidata item IDs as `unit`: `Q115359865`, `Q11570`, `Q180892`, `Q182429`, `Q3674704`, `Q483261`, `Q573`, `Q613726`, `Q651336`, `Q712226`.
   - Confirmed leaking into the live Managed AI prompt for `"What is Earth surface area and orbital period?"` (`hasQ712226: true`, `hasQ573: true`).

4. **False-Positive Retrieval & Irrelevant Context Injection (Substring Matching Without Word Boundaries)**
   - `src/services/knowledge/builtin/retrievalEngine.ts:247-253` checks `titleNorm.includes(tok)` / `textNorm.includes(tok)` instead of word-boundary matching, and `STOPWORDS` misses common everyday words (`want`, `home`, `now`, `had`, `bad`, `day`, `work`, `my`, `with`, `friends`, `go`).
   - Confirmed leaking straight into outgoing LLM requests (`executeNeuralRequest()`):
     - `"I want to go home now"` → Managed AI & Personal BYOK both injected `Trigonometry` (score 45) + `Q897` Gold mass (`196.966570 Q483261`).
     - `"I had a bad day at work"` → Managed AI injected `Computer network` (score 41).
     - `"Tell me about my weekend plans with friends"` → `searchKnowledge()` scored `Astronomy` 30 (`gatePass: true`, `wouldInject: true`).
     - `"What is Earth surface area and orbital period?"` → top chunk was **`Periodic table`** (score 45, `"period"` inside `"periodic"`), confirmed reaching Managed AI wire (`hasPeriodicTable: true`).
     - `"What is the value of pi?"` → top chunk was **`Statistics`** (score 30, `"pi"` substring).
     - `"Compare merge sort and quicksort time complexity"` → top chunk was **`Computer security`** (score 30) and top fact `Q243348 point_in_time: 2011-01`.
     - `"hi"` → `searchKnowledge()` scored `Neural network (machine learning)` 30 (only blocked from injection by `promptText.length >= 6` in `neuralController.ts:629`).

### MEDIUM Severity

5. **Low-Quality / Stub Articles in `news_archive` (and 0 Facts)**
   - `2024 in science` (EN): **49 chars** (`"The following scientific events occurred in 2024."`)
   - `2025 in science` (EN): **168 chars** (UN quantum year boilerplate only)
   - `২০২৫` (BN): **197 chars** (Gregorian calendar boilerplate only)
   - `news_archive` has `0` Wikidata facts.
   - *(Borderline note: `বাংলাদেশের বিভাগসমূহ` in `bangladesh` is 270 chars — a clean list of the 8 divisions, short but factually useful.)*

6. **Cross-Category Misclassification & Missing Bengali Article**
   - `Q2111` (`speed of light in vacuum`) is placed in **`mathematics`** instead of **`science`**.
   - `Earth` Wikipedia document is in **`world`** (`SCI_HAS_EARTH_DOC: false`), while `Q2` (Earth) structured facts are in **`science`**.
   - `bangladesh` contains EN `Education in Bangladesh` (12 EN / 11 BN total), while its Bengali counterpart (`বাংলাদেশের শিক্ষা`) is missing from the shard.

7. **`offlineReady` Reports `true` Even When Shards Are Corrupted**
   - `src/services/knowledge/builtin/retrievalEngine.ts:447` hardcodes `offlineReady: true` whenever `manifest` loads.
   - Confirmed via in-memory byte corruption of `mathematics.json.gz`: `verifyDatasetIntegrity()` returned `state: "corrupted"` (8/9 verified, 1 failed), yet `getDatasetStatus()` still returned `offlineReady: true`.
   - `src/components/settings/BuiltInKnowledgeSection.tsx:143` also unconditionally displays `"· Offline Ready"` regardless of `state`.

8. **Hardcoded `maxKnowledgeTokens: 700` in `neuralController.ts`**
   - `contextBuilder.ts` supports dynamic scaling via `modelContextWindowTokens` and `maxInputChars`, **but** `src/services/neural/neuralController.ts:648-651` hardcodes `maxKnowledgeTokens: 700`, which overrides dynamic model/limit sizing in `resolveKnowledgeTokenBudget()`.

### LOW / Informational

9. **`manifest.json` Has No Self-Hash or Signature Verification**
   - `BuiltinKnowledgeStore.verifyAllShards()` validates every shard's SHA-256 and JSON schema against `manifest.json`, but `loadManifest()` does not verify a pinned digest/signature of `manifest.json` itself or deeply validate every shard entry schema.

10. **Reasoning-Classified Requests Bypass Built-in Knowledge**
    - `src/services/neural/neuralController.ts:628` restricts built-in knowledge lookup to `classification.type === "chat"`. Queries routed as `reasoning` (if any) skip built-in knowledge lookup. *(In our probe, `"Prove the Pythagorean theorem step by step"` and `"Why does gravity bend light according to general relativity?"` classified as `chat`, so they were eligible.)*

---

## Exact Commands & Verification Results

1. **Asset / Manifest / SHA-256 Audit (`public/`, `dist/`, `android/`):**
   - Command: `node --input-type=module -e '...crypto sha256 check across public/knowledge/builtin, dist/knowledge/builtin, android/app/src/main/assets/public/knowledge/builtin...'`
   - Result: Exit `0`. `public/` (`allMatch: true`, 9/9, `234,941 B` total), `dist/` (`allMatch: true`, 9/9, `234,941 B` total), `android/app/src/main/assets/public/knowledge/builtin` (`exists: false`).

2. **RAM LRU Cap Probe (All 9 Shards Sequentially):**
   - Command: `node --import tsx --input-type=module -e '...load all 9 shards via BuiltinKnowledgeStore...'`
   - Result: Exit `0`. `LRU_MAX: 3` (`[["mathematics",1],["science",2],["computer_science",3],["ai_technology",3],["bangladesh",3],["world",3],["language",3],["education",3],["news_archive",3]]`).

3. **Multilingual Retrieval, Context Builder Fence Escape, Wikidata & Corruption Probe:**
   - Command: `node --import tsx --input-type=module -e '...searchKnowledge, getRelatedFacts, buildBuiltinKnowledgeContext, verifyDatasetIntegrity, getDatasetStatus...'`
   - Result: Exit `0`. Confirmed fence escape (`closingTagCount: 1`, `hasRedacted: true`, `hasRawExternalTag: false`), `Q902` stale populations, `CORRUPT_SIM` (`statusState: "corrupted"`, `statusOfflineReady: true`), and substring false positives.

4. **End-to-End `executeNeuralRequest()` Wire Capture (Managed AI & Personal BYOK):**
   - Command: `node --import tsx --input-type=module -e '...setUniversalFetchForTests + executeNeuralRequest for Managed AI (9 probes) & Personal BYOK (4 probes)...'`
   - Result: Exit `0`. Confirmed `<UNTRUSTED_BUILTIN_KNOWLEDGE>` reaches outgoing JSON `messages[system]` payload on both paths, confirmed `49537147` / `Q712226` / `Q573` / `Periodic table` / `Trigonometry` / `Computer network` wire leakage, and confirmed `irrel_greeting`, `realtime_weather`, and `empty_nonsense` stay clean (`hasFence: false`).

5. **Dataset Coverage & Anomaly Scan (All 9 Gzipped Shards):**
   - Command: `node --input-type=module -e '...gunzip all 9 shards, sum chunk lengths, scan duplicates/disambiguations/stubs/Q-unit IDs/null modified/population/constants...'`
   - Result: Exit `0`. `162` docs (`103` EN / `59` BN), `312` facts (`312` `modified: null`, `40` raw Q-ID units), `573` chunks, `0` duplicates, `0` disambiguations.

6. **Automated Test Suite:**
   - Command: `node --import tsx --test --test-force-exit tests/builtinKnowledge.test.ts tests/knowledgeSystem.test.ts tests/webSearchIntegration.test.ts tests/webSearchAgent.test.ts tests/chatProviderRouting.test.ts tests/dualModeManagedAi.test.ts tests/masterRoutingAndApi.test.ts tests/webSearchToggle.test.ts`
   - Result: Exit `0`. **`tests 83 | suites 10 | pass 83 | fail 0 | cancelled 0 | skipped 0 | duration_ms 12178.82145`**.

7. **Type Check (`lint_applet`):**
   - Command: `tsc --noEmit`
   - Result: Exit `0` (`Linting completed successfully`).

8. **Production Build (`compile_applet`):**
   - Result: **`Build succeeded - the applet is compiled`**.

---

## Audit Boundaries

- No source files, tests, scripts, datasets, or configs were modified.
- No fixes were applied (awaiting user review of confirmed findings).
- No commits, pushes, merges, deployments, or cloud/Firebase/Cloudflare changes were performed.
- No physical Android device testing was performed.
