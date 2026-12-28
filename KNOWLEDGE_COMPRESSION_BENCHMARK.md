# JARVIS Mobile — Knowledge Compression & Retrieval Benchmark

**Date:** 2026-12-28  
**Dataset Version:** `2026.12.28.1`  
**Environment:** Linux container, Node.js `v22.24.0` (`node:zlib`), Python `3` (`sqlite3 3.40.1` with FTS5).  
**Notice:** Benchmarks below were executed directly on real fetched Wikipedia (`CC BY-SA 4.0`) and Wikidata (`CC0 1.0`) snapshots. Physical Android device benchmarks were **NOT** executed in this container.

---

## 1. Real Measured Storage & Compression Results

| Format / Method | Size (Bytes) | Ratio vs Processed | Ratio vs Raw (`776,479 B`) | Compress Time | Runtime Android WebView Support |
| :--- | ---: | ---: | ---: | ---: | :--- |
| Raw Snapshots (`wikipedia_extracts.jsonl` + `wikidata_facts.json`) | `776,479` | — | `1.00×` | — | Build-time only |
| Normalized Bundle (`normalized_bundle.json`) | `1,032,724` | `1.00×` | `0.75×` | — | Expands due to chunk/source/attribution metadata |
| Sharded Uncompressed JSON (9 categories) | `1,032,963` | `1.00×` | `0.75×` | — | Baseline |
| **Sharded Gzip Level 9 (`*.json.gz` — SELECTED)** | **`221,626`** | **`4.66×`** | **`3.50×`** | **`97.15 ms`** | **Native `DecompressionStream("gzip")`, 0 extra deps** |
| Sharded Zstandard Level 19 | `179,337` | `5.76×` | `4.33×` | `781.57 ms` | Requires WASM/native decoder (not adopted) |
| Sharded Brotli Quality 11 | `156,013` | `6.62×` | `4.98×` | `2,343.77 ms` | No `DecompressionStream("brotli")` in WebView yet |
| Whole Bundle Gzip Level 9 | `221,373` | `4.67×` | `3.51×` | — | Loads all 9 categories into RAM (rejected) |
| Whole Bundle Zstandard Level 19 | `153,078` | `6.75×` | `5.07×` | — | Requires decoder + full-DB RAM load |
| Whole Bundle Brotli Quality 11 | `141,014` | `7.32×` | `5.51×` | — | Requires decoder + full-DB RAM load |
| SQLite 3.40.1 + FTS5 (`VACUUM`, `page_size=4096`) | `2,080,768` | `0.50×` | `0.37×` | `481.66 ms` | Build/native artifact (FTS5 index adds ~1 MB) |
| SQLite 3.40.1 + FTS5 (Gzip Level 9) | `593,254` | `1.74×` | `1.31×` | — | Requires native copy + unzip on first launch |

### Why Sharded Gzip Was Chosen for Runtime
- Only **`42 KB` larger** than sharded Zstandard (`221 KB` vs `179 KB`) and **`65 KB` larger** than sharded Brotli (`221 KB` vs `156 KB`), while avoiding any 200 KB–1.5 MB WASM decompressor dependency.
- Compresses **8× faster** than Zstandard and **24× faster** than Brotli during builds (`97.15 ms` total).
- Enables **lazy per-category loading** (max **3 shards** retained in RAM via LRU — typically `~30–115 KB` uncompressed in memory instead of loading all 9 shards).

---

## 2. Per-Category Shard Compression Breakdown

| Category | Uncompressed (B) | Gzip (B) | Ratio |
| :--- | ---: | ---: | ---: |
| `science` | 182,814 | 37,864 | `4.83×` |
| `bangladesh` | 182,155 | 37,822 | `4.82×` |
| `computer_science` | 107,320 | 22,581 | `4.75×` |
| `world` | 188,790 | 40,039 | `4.72×` |
| `language` | 77,788 | 16,624 | `4.68×` |
| `education` | 65,439 | 14,564 | `4.49×` |
| `mathematics` | 98,498 | 22,181 | `4.44×` |
| `ai_technology` | 79,378 | 18,144 | `4.37×` |
| `news_archive` | 50,781 | 11,807 | `4.30×` |

---

## 3. Retrieval Performance Benchmarks

### A. Runtime Sharded Engine (Node.js `v22.24.0`, Cold vs Warm LRU Shard)

| Query | Language | Scanned Categories | Chunks | Facts | Cold (ms) | Warm (ms) | Top Match |
| :--- | :---: | :--- | ---: | ---: | ---: | ---: | :--- |
| `quantum mechanics` | `en` | `science` | 3 | 0 | `46.06` | `12.25` | `Quantum mechanics` |
| `Bangladesh Liberation War` | `en` | `bangladesh` | 3 | 6 | `14.68` | `11.06` | `Bangladesh Liberation War` |
| `বাংলাদেশের স্বাধীনতা যুদ্ধ` | `bn` | `bangladesh` | 3 | 6 | `16.31` | `11.16` | `বাংলাদেশের স্বাধীনতা যুদ্ধ` |
| `বীজগণিত` | `bn` | `mathematics` | 3 | 0 | `8.46` | `5.52` | `বীজগণিত` |
| `বাংলাদেশের capital Dhaka` | `bn` | `bangladesh` | 3 | 6 | `10.40` | `11.79` | `Dhaka` |

### B. SQLite 3.40.1 FTS5 Artifact (`unicode61` tokenizer)

| Benchmark Query | Hits | Latency (ms) |
| :--- | ---: | ---: |
| `quantum mechanics` | 5 | `0.405` |
| `Liberation War Bangladesh` | 5 | `0.078` |
| `বাংলাদেশ স্বাধীনতা` | 5 | `0.151` |
| `বীজগণিত` | 5 | `0.080` |

---

## 4. Processing Time & Information-Preservation Limitations

- **Full ingestion + dedup + chunking + multi-algo benchmark build time:** `6,341.14 ms` (`6.34 s`; dominated by Brotli q=11 `2.34 s` and Zstd l=19 `0.78 s`).
- **SQLite FTS5 build + `VACUUM` + `integrity_check`:** `481.66 ms` (`integrity_check = ok`).
- **Information-preservation limits:**
  - Lossless compression (gzip/brotli/zstd) preserves **100%** of ingested characters, numbers, units, dates, and Bengali script verbatim.
  - Because lead extracts (`exintro=1`) are selected instead of full encyclopedic pages, deep section details outside article introductions are **not** present (clearly a **curation** trade-off, not lossless compression of full Wikipedia).
  - Deduplication removes only exact duplicate URLs/content fingerprints and never alters factual qualifications.
  - Physical budget Android CPU/WebView decompression latency remains unverified until device testing.
