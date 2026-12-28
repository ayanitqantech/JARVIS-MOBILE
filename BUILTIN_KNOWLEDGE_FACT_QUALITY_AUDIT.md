# Built-in Knowledge Fact Quality Audit (`2026.12.28.1` → `2026.12.28.2`)

Audit timestamp: `2026-12-28T11:38:34.829Z` (Wikidata API re-audit), shard rebuild `2026-12-28T11:40:25.371Z`.

## 1. Summary Totals

| Metric | Value |
| --- | --- |
| Previous entities | 44 |
| Kept entities | **41** (3 misidentified quarantined) |
| Previous raw facts | 312 |
| Post-remediation raw facts | **274** |
| Quarantined records (`quarantined_facts.json`) | **19** (3 entities + 16 facts) |
| Deduplicated duplicate facts during ingest | **1** (duplicate `Q183` Berlin statement collapsed) |
| Final packaged facts (`2026.12.28.2`) | **273** |
| Unresolved unit Q-IDs in output | **0** |
| Null `modified_at` in output | **0** |
| Category moves | **1** (`Q2111` speed of light in vacuum: `mathematics` → `science`) |
| Rejected `news_archive` stub documents | **3** (`minExtractLen = 240`: `2024 in science`, `2025 in science`, `২০২৫`) |

## 2. Resolved Unit Q-IDs

| Wikidata Unit ID | Canonical Symbol | English Label | Bengali Label |
| --- | --- | --- | --- |
| `Q712226` | `km²` | square kilometre | বর্গ কিলোমিটার |
| `Q573` | `days` | day | দিন |
| `Q613726` | `Yg` | yottagram | ইয়োট্টাগ্রাম |
| `Q115359865` | `Rg` | ronnagram | রোনাগ্রাম |
| `Q180892` | `solar mass` | solar mass | সৌর ভর |
| `Q651336` | `Jupiter mass` | Jupiter mass | বৃহস্পতির ভর |
| `Q483261` | `Da` | dalton | ডাল্টন |
| `Q182429` | `m/s` | metre per second | মিটার প্রতি সেকেন্ড |

Note: `Q11570` (`kg`) occurred only on the quarantined misidentified entity `Q230881` (`Sesil Karatantcheva`, `mass: 63.5`).

## 3. Verified Key Population, Constant & Historical Facts

| Entity ID | Property | Subject | Value | Unit | `valid_from` | `valid_until` | `temporal_scope` | `statement_rank` | `has_explicit_reference` | `modified_at` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `Q2` | `P1082` | Earth | `8117059282` | — | `2025-05-09` | — | `current_snapshot` | `preferred` | `true` | `2026-12-28T05:36:56Z` |
| `Q2111` | `P1181` | speed of light in vacuum | `299792458` | `m/s` | `1983` | — | `timeless` | `normal` | `true` | `2026-12-28T05:44:17Z` |
| `Q167` | `P1181` | pi | `3.14159265...` (125 decimals) | — | — | — | `timeless` | `preferred` | `true` | `2026-12-28T05:37:40Z` |
| `Q902` | `P1082` | Bangladesh | `171466990` | — | `2023` | — | `current_snapshot` | `preferred` | `true` | `2026-12-26T15:52:43Z` |
| `Q1354` | `P17` | Dhaka | `Bangladesh` | — | `1971-03-26` | — | `current_snapshot` | `preferred` | `true` | `2026-12-26T16:29:10Z` |
| `Q1354` | `P17` | Dhaka | `Pakistan` | — | `1956-03-12` | `1971-03-26` | `historical` | `normal` | `false` | `2026-12-26T16:29:10Z` |
| `Q1354` | `P1082` | Dhaka | `16800000` | — | `2017` | — | `current_snapshot` | `preferred` | `true` | `2026-12-26T16:29:10Z` |
| `Q668` | `P1082` | India | `1326093247` | — | `2020-07` | — | `current_snapshot` | `preferred` | `true` | `2026-12-26T09:31:23Z` |
| `Q148` | `P1082` | People's Republic of China | `1404890000` | — | `2025` | — | `current_snapshot` | `preferred` | `false` | `2026-12-26T22:24:20Z` |
| `Q30` | `P1082` | United States | `340110988` | — | `2024-07-01` | — | `current_snapshot` | `preferred` | `true` | `2026-12-28T05:55:34Z` |
| `Q17` | `P1082` | Japan | `123802000` | — | `2024-10-01` | — | `current_snapshot` | `preferred` | `false` | `2026-12-26T09:24:54Z` |
| `Q145` | `P1082` | United Kingdom | `67326569` | — | `2021` | — | `current_snapshot` | `preferred` | `true` | `2026-12-28T04:16:46Z` |
| `Q183` | `P1082` | Germany | `83467117` | — | `2025-12-31` | — | `current_snapshot` | `preferred` | `true` | `2026-12-26T15:44:25Z` |
| `Q142` | `P1082` | France | `68605616` | — | `2025-01-01` | — | `current_snapshot` | `preferred` | `true` | `2026-12-26T09:27:02Z` |

## 4. Quarantined Records (`data/builtin-knowledge/build/quarantined_facts.json`)

| # | Type | Entity | Property | Subject | Value | Reason |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `entity` | `Q46635` | — | Sportech | — | Misidentified entity: Wikidata `Q46635` is 'Sportech' (business), not Sylhet. |
| 2 | `entity` | `Q243348` | — | January 2011 | — | Misidentified entity: Wikidata `Q243348` is 'January 2011' (calendar month), not Rajshahi. |
| 3 | `entity` | `Q230881` | — | Sesil Karatantcheva | — | Misidentified entity: Wikidata `Q230881` is 'Sesil Karatantcheva' (human, mass 63.5 kg), not Khulna. |
| 4 | `fact` | `Q2` | `P1814` | Earth | `ちきゅう` | Wrong property mapping: `P1814` is Japanese 'name in kana', not `numeric_value`. |
| 5 | `fact` | `Q283` | `P1814` | water | `みず` | Wrong property mapping: `P1814` is Japanese 'name in kana', not `numeric_value`. |
| 6 | `fact` | `Q283` | `P1814` | water | `みづ` | Wrong property mapping: `P1814` is Japanese 'name in kana', not `numeric_value`. |
| 7 | `fact` | `Q46635` | `P31` | Sportech | `business` | Misidentified entity (not Sylhet). |
| 8 | `fact` | `Q243348` | `P585` | January 2011 | `2011-01` | Misidentified entity (not Rajshahi). |
| 9 | `fact` | `Q243348` | `P31` | January 2011 | `January` | Misidentified entity (not Rajshahi). |
| 10 | `fact` | `Q243348` | `P31` | January 2011 | `calendar month of a given year` | Misidentified entity (not Rajshahi). |
| 11 | `fact` | `Q230881` | `P2067` | Sesil Karatantcheva | `63.5` (`Q11570`) | Misidentified entity (not Khulna). |
| 12 | `fact` | `Q230881` | `P31` | Sesil Karatantcheva | `human` | Misidentified entity (not Khulna). |
| 13 | `fact` | `Q17` | `P1814` | Japan | `にっぽん` | Wrong property mapping: `P1814` is Japanese 'name in kana', not `numeric_value`. |
| 14 | `fact` | `Q17` | `P1814` | Japan | `にほん` | Wrong property mapping: `P1814` is Japanese 'name in kana', not `numeric_value`. |
| 15 | `fact` | `Q405` | `P625` | Moon | `0.0000, 0.0000` (`deg`) | Degenerate Moon center coordinate carries no meaningful location. |
| 16 | `fact` | `Q677` | `P279` | iron | `medication` | Overly broad ontology claim without dosage context. |
| 17 | `fact` | `Q183` | `P571` | Germany | `1933` | Historical regime inception date misleading alongside modern Federal Republic (`1949-05-23`). |
| 18 | `fact` | `Q1860` | `P17` | English | `American Samoa` | Arbitrary partial territory slice for English language. |
| 19 | `fact` | `Q1860` | `P17` | English | `Anguilla` | Arbitrary partial territory slice for English language. |

Additionally, upstream preferred-rank filtering during re-audit excluded superseded historical values reported in the prior audit (`Bangladesh: 49537147 / 50953503`, `Earth: 7000000 / 50000000`, Rømer's 1676 `220000` estimate for speed of light, and crude `pi = 3`).

## 5. Known Remaining Upstream Wikidata Quirks (Documented Transparently)

These upstream Wikidata quirks remain present and are intentionally NOT fabricated or manually overridden:
- `Q148` (China, `1404890000`, `2025`) and `Q17` (Japan, `123802000`, `2024-10-01`): preferred-rank Wikidata population statements returned `has_explicit_reference: false`.
- `Q142` (France, `P30` continent): retains both `Europe` (`preferred`, `ref=true`) and `Africa` (`normal`, `ref=false`, due to overseas departments).
- `Q30` (United States, `P37` official language): Wikidata has no federal preferred-rank English claim, so `Hawaiian` and `Spanish` (`normal`, `ref=false`) appear.

## 6. Per-Category Shard Breakdown (`2026.12.28.2`)

| Category | Docs | Facts | Chunks | Raw Bytes | Gzip Bytes | Ratio | SHA-256 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `mathematics` | 20 | 7 | 59 | 98,422 | 22,133 | `4.45×` | `8f584b3124a166c786c8cb95ebe8e65a73bb8877aad87743be0cea15dc86945d` |
| `science` | 23 | 81 | 90 | 214,743 | 39,839 | `5.39×` | `e142f1f480901a50daa0f98b45d2c94f7443da352a350f6a5db574cecc2fa0a0` |
| `computer_science` | 20 | 19 | 65 | 114,671 | 23,742 | `4.83×` | `72f720903ae19ce625a0931822e9699c95f4493d70de4952aec2cec7a2a49843` |
| `ai_technology` | 17 | 19 | 49 | 86,299 | 19,077 | `4.52×` | `0d29ca73a560125798a839f77977c3a3261dce786d46f58dc61203377d44918c` |
| `bangladesh` | 23 | 26 | 94 | 188,279 | 37,845 | `4.98×` | `25775fbbf3b56e5e032fb037790bcbe104c355d7df8c0f81011b9368bbabf702` |
| `world` | 21 | 112 | 96 | 228,275 | 41,874 | `5.45×` | `cb8267cbd66021a6b89601df4c7412ba153505b5cc135dff7f10ec42dbc02727` |
| `language` | 14 | 5 | 43 | 79,082 | 17,180 | `4.60×` | `662a24f673a49beafad3cc76b83d5dd797ea5a6d5efc13a5707737dbe16dbddc` |
| `education` | 13 | 4 | 45 | 66,957 | 14,816 | `4.52×` | `44894bdb47670473dac2c198e71faa82d371258ec22baff2b467786b7658a846` |
| `news_archive` | 8 | 0 | 29 | 46,358 | 11,335 | `4.09×` | `615b1d3e7cf7acb7dca5d9e3f75ea92e84c098e550e1bf1dda74568d89b5019f` |
| **Total** | **159** | **273** | **570** | **1,123,086** | **227,841** | **`4.93×`** | Manifest `f766741a...ad1344` |
