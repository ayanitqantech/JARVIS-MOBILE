#!/usr/bin/env python3
"""
Phase 4 — Build verified SQLite 3.40+ database with FTS5 indexing from
`data/builtin-knowledge/build/normalized_bundle.json`.

Outputs:
  - `data/builtin-knowledge/build/builtin_knowledge.sqlite`
Updates `data/builtin-knowledge/build/benchmark.json` with exact SQLite &
compressed SQLite byte counts, SHA-256 checksum, and FTS5 query latency.
"""

import gzip
import hashlib
import json
import os
import sqlite3
import time

ROOT = os.getcwd()
BUILD_DIR = os.path.join(ROOT, "data", "builtin-knowledge", "build")
BUNDLE_PATH = os.path.join(BUILD_DIR, "normalized_bundle.json")
SQLITE_PATH = os.path.join(BUILD_DIR, "builtin_knowledge.sqlite")
BENCH_PATH = os.path.join(BUILD_DIR, "benchmark.json")


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()


def main() -> None:
    t0 = time.perf_counter()
    with open(BUNDLE_PATH, "r", encoding="utf-8") as f:
        bundle = json.load(f)

    if os.path.exists(SQLITE_PATH):
        os.remove(SQLITE_PATH)

    conn = sqlite3.connect(SQLITE_PATH)
    cur = conn.cursor()
    cur.execute("PRAGMA page_size = 4096;")
    cur.execute("PRAGMA journal_mode = OFF;")
    cur.execute("PRAGMA synchronous = OFF;")

    cur.executescript("""
    CREATE TABLE datasets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source TEXT NOT NULL,
      source_url TEXT NOT NULL,
      license TEXT NOT NULL,
      attribution TEXT NOT NULL,
      language TEXT NOT NULL,
      record_count INTEGER NOT NULL,
      coverage_period TEXT NOT NULL,
      last_updated TEXT NOT NULL
    );

    CREATE TABLE sources (
      id TEXT PRIMARY KEY,
      dataset_id TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      license TEXT NOT NULL,
      attribution TEXT NOT NULL,
      revision_id TEXT,
      revision_timestamp TEXT,
      retrieved_at TEXT NOT NULL
    );

    CREATE TABLE documents (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      category TEXT NOT NULL,
      language TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      source_id TEXT NOT NULL,
      revision_timestamp TEXT,
      char_count INTEGER NOT NULL
    );
    CREATE INDEX idx_docs_cat_lang ON documents(category, language);
    CREATE INDEX idx_docs_entity ON documents(entity_id);

    CREATE TABLE entities (
      entity_id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      label_en TEXT NOT NULL,
      label_bn TEXT NOT NULL,
      desc_en TEXT NOT NULL,
      desc_bn TEXT NOT NULL
    );

    CREATE TABLE structured_facts (
      id TEXT PRIMARY KEY,
      entity_id TEXT NOT NULL,
      category TEXT NOT NULL,
      subject TEXT NOT NULL,
      subject_bn TEXT NOT NULL,
      relation TEXT NOT NULL,
      property_id TEXT NOT NULL,
      object TEXT NOT NULL,
      object_bn TEXT NOT NULL,
      unit TEXT,
      source_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      modified TEXT
    );
    CREATE INDEX idx_facts_entity ON structured_facts(entity_id);
    CREATE INDEX idx_facts_cat ON structured_facts(category);

    CREATE TABLE chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      category TEXT NOT NULL,
      language TEXT NOT NULL,
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      source_id TEXT NOT NULL,
      dataset_id TEXT NOT NULL,
      dataset_version TEXT NOT NULL,
      revision_timestamp TEXT,
      chunk_index INTEGER NOT NULL,
      total_chunks INTEGER NOT NULL
    );
    CREATE INDEX idx_chunks_doc ON chunks(document_id);
    CREATE INDEX idx_chunks_cat ON chunks(category);

    CREATE VIRTUAL TABLE chunks_fts USING fts5(
      chunk_id UNINDEXED,
      category UNINDEXED,
      language UNINDEXED,
      title,
      text,
      tokenize = 'unicode61'
    );
    """)

    cur.executemany(
        "INSERT INTO datasets VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                d["id"], d["name"], d["source"], d["sourceUrl"], d["license"],
                d["attribution"], d["language"], d["recordCount"],
                d["coveragePeriod"], d["lastUpdated"],
            )
            for d in bundle["datasets"]
        ],
    )

    cur.executemany(
        "INSERT INTO sources VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                s["id"], s["datasetId"], s["title"], s["url"], s["license"],
                s["attribution"], s["revisionId"], s["revisionTimestamp"],
                s["retrievedAt"],
            )
            for s in bundle["sources"]
        ],
    )

    cur.executemany(
        "INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                d["id"], d["entityId"], d["category"], d["language"], d["title"],
                d["summary"], d["contentHash"], d["datasetId"], d["sourceId"],
                d["revisionTimestamp"], d["charCount"],
            )
            for d in bundle["documents"]
        ],
    )

    cur.executemany(
        "INSERT OR REPLACE INTO entities VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                e["entityId"], e["category"], e["labelEn"],
                e["labelBn"], e["descEn"], e["descBn"],
            )
            for e in bundle["entities"]
        ],
    )

    cur.executemany(
        "INSERT INTO structured_facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                f["id"], f["entityId"], f["category"], f["subject"],
                f["subjectBn"], f["relation"], f["propertyId"],
                f["object"], f["objectBn"], f["unit"], f["sourceId"],
                f["datasetId"], f["modified"],
            )
            for f in bundle["facts"]
        ],
    )

    cur.executemany(
        "INSERT INTO chunks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (
                c["id"], c["documentId"], c["entityId"], c["category"],
                c["language"], c["title"], c["text"], c["sourceId"],
                c["datasetId"], c["datasetVersion"], c["revisionTimestamp"],
                c["chunkIndex"], c["totalChunks"],
            )
            for c in bundle["chunks"]
        ],
    )

    cur.executemany(
        "INSERT INTO chunks_fts VALUES (?, ?, ?, ?, ?)",
        [
            (c["id"], c["category"], c["language"], c["title"], c["text"])
            for c in bundle["chunks"]
        ],
    )

    conn.commit()
    cur.execute("VACUUM;")
    cur.execute("PRAGMA integrity_check;")
    integrity = cur.fetchone()[0]
    assert integrity == "ok", f"SQLite integrity check failed: {integrity}"

    # Benchmark real FTS5 queries (English & Bengali)
    query_timings = {}
    for label, q in [
        ("en_quantum", "quantum mechanics"),
        ("en_bangladesh", "Liberation War Bangladesh"),
        ("bn_bangladesh", "বাংলাদেশ স্বাধীনতা"),
        ("bn_math", "বীজগণিত"),
    ]:
        tq = time.perf_counter()
        rows = cur.execute(
            "SELECT chunk_id, title FROM chunks_fts WHERE chunks_fts MATCH ? LIMIT 5",
            (q,),
        ).fetchall()
        ms = (time.perf_counter() - tq) * 1000.0
        query_timings[label] = {"hits": len(rows), "latencyMs": round(ms, 3)}

    conn.close()

    sqlite_bytes = os.path.getsize(SQLITE_PATH)
    with open(SQLITE_PATH, "rb") as f:
        sqlite_data = f.read()
    sqlite_gz_bytes = len(gzip.compress(sqlite_data, compresslevel=9))
    sqlite_sha = sha256_file(SQLITE_PATH)
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    with open(BENCH_PATH, "r", encoding="utf-8") as f:
        bench = json.load(f)

    bench["sqlite"] = {
        "file": "data/builtin-knowledge/build/builtin_knowledge.sqlite",
        "sqliteVersion": sqlite3.sqlite_version,
        "fts5Enabled": True,
        "integrityCheck": integrity,
        "uncompressedBytes": sqlite_bytes,
        "gzipBytes": sqlite_gz_bytes,
        "gzipRatio": round(sqlite_bytes / max(1, sqlite_gz_bytes), 2),
        "sha256": sqlite_sha,
        "buildElapsedMs": elapsed_ms,
        "fts5QueryBenchmark": query_timings,
    }
    with open(BENCH_PATH, "w", encoding="utf-8") as f:
        json.dump(bench, f, indent=2)

    print(json.dumps(bench["sqlite"], indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
