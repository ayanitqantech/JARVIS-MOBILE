# JARVIS Mobile — Built-in Knowledge Dataset Catalog

**Dataset Version:** `2026.12.28.1`  
**Build Date:** `2026-12-28`  
**Oldest Article Revision:** `2024-03-14T19:20:46Z`  
**Newest Article Revision:** `2026-12-28T10:54:40Z`  
**Coverage Notice:** Real open-license encyclopedic lead summaries (`CC BY-SA 4.0`) and structured entity facts (`CC0 1.0`). This is **NOT** an exhaustive archive of every world or Bangladesh news event through December 28, 2026. No copyrighted news articles were scraped, copied, or fabricated.

---

## 1. Included Datasets (Verified Real Files on Disk)

| Dataset ID | Dataset Name | Source & URL | License | Attribution Requirement | Language | Record Count | Coverage Period | Last Updated |
| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :--- | :--- |
| `enwiki_cc_by_sa_4` | English Wikipedia Curated Lead Extracts | English Wikipedia (`https://en.wikipedia.org/w/api.php`) | **CC BY-SA 4.0** | Credit English Wikipedia contributors + link + license | `en` | **103 docs** | Historical–`2026-12-28` | `2026-12-28T10:54:40Z` |
| `bnwiki_cc_by_sa_4` | Bengali Wikipedia Curated Lead Extracts | Bengali Wikipedia (`https://bn.wikipedia.org/w/api.php`) | **CC BY-SA 4.0** | Credit Bengali Wikipedia contributors + link + license | `bn` | **59 docs** | Historical–`2026-12-28` | `2026-12-28T10:54:40Z` |
| `wikidata_cc0` | Wikidata Structured Entity Facts | Wikidata (`https://www.wikidata.org/w/api.php`) | **CC0 1.0** | Public Domain dedication (attribution retained for provenance) | `en+bn` | **312 facts** (44 entities) | Verified snapshot `2026-12-28` | `2026-12-28` |

---

## 2. Raw vs Processed vs Compressed Inventory

| Raw File | Bytes | SHA-256 (Combined Raw) |
| :--- | ---: | :--- |
| `data/builtin-knowledge/raw/wikipedia_extracts.jsonl` | `634,468` | — |
| `data/builtin-knowledge/raw/wikidata_facts.json` | `142,011` | — |
| **Combined Raw Total** | **`776,479`** | `333b95151ac9141c1432f9f6b576a02a5c8c431951f2e0fd5be0e4715b81500d` |
| Normalized Bundle (`data/builtin-knowledge/build/normalized_bundle.json`) | `1,032,724` | *(includes chunk metadata, source records & attribution)* |
| Sharded Uncompressed Total (9 categories) | `1,032,963` | — |
| **Packaged Sharded Gzip Total (`public/knowledge/builtin/shards/*.json.gz`)** | **`221,626`** | See per-shard table below |
| Packaged Manifest (`public/knowledge/builtin/manifest.json`) | `13,315` | `91a4b25fd0e1a25f1a1e0a4422cb15675d926cee5f7fd231db1b63a54ba7581d` |
| SQLite 3.40.1 + FTS5 DB (`data/builtin-knowledge/build/builtin_knowledge.sqlite`) | `2,080,768` (`593,254` gz) | `4d3cab8096913cf3fb7df080d66a0c6b03ea31b17c57ab447c75e060b3247cd2` |

---

## 3. Category Coverage & Per-Shard Checksums

| Category | Docs | Facts | Chunks | Languages | Uncompressed (B) | Gzip (B) | SHA-256 |
| :--- | ---: | ---: | ---: | :---: | ---: | ---: | :--- |
| `mathematics` | 20 | 13 | 59 | `bn, en` | 98,498 | 22,181 | `d153dd5eb3e2bd180880ec90b7c51c1a1f4d76aad3437efd5859a9272b818c3a` |
| `science` | 23 | 85 | 90 | `bn, en` | 182,814 | 37,864 | `4a5e4b9cb6a90257a899ccaf5b1cdc20daa5e59d25617310cdaf34950dad6103` |
| `computer_science` | 20 | 19 | 65 | `bn, en` | 107,320 | 22,581 | `015b50a9b3971df43d1186d5f2f46269a172781505f8c58b271709b58e715ab2` |
| `ai_technology` | 17 | 20 | 49 | `bn, en` | 79,378 | 18,144 | `d860263eaa1e056984179a435da8a6b940e4efb020ae87b0f5a8f1dab26e0c4e` |
| `bangladesh` | 23 | 34 | 94 | `bn, en` | 182,155 | 37,822 | `afeda97c150c38af6a57d6d101e2f3b52a24e2eb3f4298cf7f03c8e758611f57` |
| `world` | 21 | 130 | 96 | `bn, en` | 188,790 | 40,039 | `fe7e3be48113b2480f6b70a68cc1b45cd8aa6294fa8bb0abb073e60d4c32492f` |
| `language` | 14 | 7 | 43 | `bn, en` | 77,788 | 16,624 | `dc48952c73feb65d0840e53695a00f1b5f2013fc6ac1281e4dd06b882d0c585c` |
| `education` | 13 | 4 | 45 | `bn, en` | 65,439 | 14,564 | `ddd4fe767831f462a64fc89dc46812937c55b158b7e1c5a6403a3853c3c35308` |
| `news_archive` | 11 | 0 | 32 | `bn, en` | 50,781 | 11,807 | `130bc469d906d44a7db5175ae1ab3b1b4ac673b71c4ab56c1442f6b185d3b38a` |
| **TOTAL** | **162** | **312** | **573** | `bn, en` | **1,032,963** | **221,626** | *(9/9 verified)* |

---

## 4. Honest Gaps & Excluded Content

- **2 requested Bengali Bangladesh Wikipedia titles returned no extract** and were NOT fabricated: `বাংলাদেশের শিক্ষা` and `বাংলাদেশের সরকার` (English equivalents `Education in Bangladesh` and `Bangladesh` overview ARE included).
- **Commercial / copyrighted news outlets** (Reuters, AP, BBC, Prothom Alo, Daily Star, etc.): **NOT redistributed** due to copyright restrictions. The `news_archive` shard contains only verified `CC BY-SA 4.0` Wikipedia encyclopedic timeline summaries (`2024`, `2025`, `2026`, `2024 Bangladesh quota reform movement`, `2024 in science`, `2025 in science`, `Artificial intelligence boom`, plus Bengali equivalents) with exact revision timestamps.
- **Full-article Wikipedia dumps / multi-GB corpora:** Intentionally excluded to keep Android APK growth compact (`~230 KB` total packaged assets). The streaming ingestion pipeline (`scripts/builtin-knowledge/ingest_and_build.mjs`) supports JSONL/CSV/XML/TXT/Markdown scaling whenever larger approved open-license dumps are provided.
