/**
 * Phase 3 & 4 — Streaming Ingestion, Normalization, Deduplication, Chunking,
 * Compression Benchmarking & Sharded Runtime Pack Builder (Build-Time Only).
 *
 * Supported input formats (streaming where applicable):
 *   - JSONL (streamed line-by-line via readline)
 *   - JSON
 *   - CSV (streaming parser helper exported)
 *   - XML (minimal safe element parser helper exported)
 *   - TXT / Markdown (streaming helper exported)
 *   - SQLite (via companion `build_sqlite.py`)
 *
 * Outputs:
 *   - `public/knowledge/builtin/manifest.json`
 *   - `public/knowledge/builtin/shards/<category>.json.gz`
 *   - `data/builtin-knowledge/build/normalized_bundle.json` (input to SQLite FTS5 builder)
 *   - `data/builtin-knowledge/build/benchmark.json`
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";

export const DATASET_VERSION = "2026.12.28.2";
export const COVERAGE_END_DATE = "2026-12-28";

const ROOT = process.cwd();
const RAW_DIR = path.join(ROOT, "data/builtin-knowledge/raw");
const BUILD_DIR = path.join(ROOT, "data/builtin-knowledge/build");
const OUT_DIR = path.join(ROOT, "public/knowledge/builtin");
const SHARDS_DIR = path.join(OUT_DIR, "shards");

const CATEGORY_LABELS = {
  mathematics: "Mathematics",
  science: "Science",
  computer_science: "Computer Science",
  ai_technology: "AI & Technology",
  bangladesh: "Bangladesh Knowledge",
  world: "World Knowledge",
  language: "Language (EN/BN)",
  education: "Education",
  news_archive: "Important Timeline & Events Archive",
};

const VALID_CATEGORIES = new Set(Object.keys(CATEGORY_LABELS));

function sha256Hex(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function normalizeText(raw) {
  return String(raw || "")
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isSafeHttpsUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:" && !u.username && !u.password && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function normalizeEntityId(raw) {
  return String(raw || "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}

/**
 * Splits a normalized text explanation into coherent topic-sized semantic chunks
 * (~320–680 characters) preserving paragraph and sentence boundaries, numbers,
 * units, and dates verbatim (never lossy rewriting).
 */
function chunkText(text, targetChars = 560, minChars = 140) {
  const clean = normalizeText(text);
  if (!clean) return [];
  if (clean.length <= targetChars + 120) return [clean];

  const paragraphs = clean.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buf = "";

  for (const para of paragraphs) {
    if (!buf) {
      if (para.length <= targetChars + 120) {
        buf = para;
      } else {
        // Split overly long paragraph by sentence markers (English `. ! ?` and Bengali `।`)
        const sentences = para.match(/[^.!?।]+[.!?।]*/g) || [para];
        for (const sent of sentences) {
          const s = sent.trim();
          if (!s) continue;
          if ((buf + " " + s).trim().length > targetChars && buf.length >= minChars) {
            chunks.push(buf.trim());
            buf = s;
          } else {
            buf = (buf ? buf + " " : "") + s;
          }
        }
      }
    } else if ((buf + "\n" + para).length <= targetChars + 80) {
      buf += "\n" + para;
    } else {
      chunks.push(buf.trim());
      buf = para;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

/** Streaming line-by-line JSONL reader (never loads full raw file into RAM). */
async function streamJsonl(filePath, onRecord) {
  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let lineNo = 0;
  let malformed = 0;
  for await (const line of rl) {
    lineNo++;
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      await onRecord(obj, lineNo);
    } catch {
      malformed++;
    }
  }
  return { lineNo, malformed };
}

/** Reusable streaming CSV reader helper for future open-data imports. */
export async function streamCsv(filePath, onRow) {
  const stream = fs.createReadStream(filePath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let headers = null;
  for await (const line of rl) {
    if (!line.trim()) continue;
    const cols = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && line[i + 1] === '"' && inQuotes) {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === "," && !inQuotes) {
        cols.push(cur);
        cur = "";
      } else {
        cur += ch;
      }
    }
    cols.push(cur);
    if (!headers) {
      headers = cols.map((h) => h.trim());
    } else {
      const row = {};
      headers.forEach((h, idx) => {
        row[h] = (cols[idx] ?? "").trim();
      });
      await onRow(row);
    }
  }
}

/** Reusable TXT / Markdown reader helper (chunk-by-heading). */
export function parseMarkdownSections(mdText, defaultTitle = "Document") {
  const lines = normalizeText(mdText).split("\n");
  const sections = [];
  let title = defaultTitle;
  let body = [];
  for (const line of lines) {
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    if (heading) {
      if (body.length > 0) {
        sections.push({ title, text: body.join("\n").trim() });
        body = [];
      }
      title = heading[1].trim();
    } else {
      body.push(line);
    }
  }
  if (body.length > 0) sections.push({ title, text: body.join("\n").trim() });
  return sections;
}

/** Minimal safe XML tag extractor (zero entity expansion / XXE risk). */
export function extractXmlTagValues(xmlText, tagName) {
  const safeTag = tagName.replace(/[^A-Za-z0-9_:-]/g, "");
  const re = new RegExp(`<${safeTag}[^>]*>([\\s\\S]*?)</${safeTag}>`, "gi");
  const out = [];
  let m;
  while ((m = re.exec(xmlText)) !== null) {
    out.push(normalizeText(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ")));
  }
  return out;
}

function measureCompression(label, buf) {
  const t0 = performance.now();
  const gz = zlib.gzipSync(buf, { level: 9 });
  const gzMs = performance.now() - t0;

  const t1 = performance.now();
  const br = zlib.brotliCompressSync(buf, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  });
  const brMs = performance.now() - t1;

  const t2 = performance.now();
  const zst = zlib.zstdCompressSync(buf, {
    params: { [zlib.constants.ZSTD_c_compressionLevel]: 19 },
  });
  const zstMs = performance.now() - t2;

  return {
    label,
    uncompressedBytes: buf.length,
    gzipBytes: gz.length,
    gzipRatio: Number((buf.length / Math.max(1, gz.length)).toFixed(2)),
    gzipMs: Number(gzMs.toFixed(2)),
    brotliBytes: br.length,
    brotliRatio: Number((buf.length / Math.max(1, br.length)).toFixed(2)),
    brotliMs: Number(brMs.toFixed(2)),
    zstdBytes: zst.length,
    zstdRatio: Number((buf.length / Math.max(1, zst.length)).toFixed(2)),
    zstdMs: Number(zstMs.toFixed(2)),
    gzBuffer: gz,
  };
}

async function main() {
  const buildStartMs = performance.now();
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.mkdirSync(SHARDS_DIR, { recursive: true });

  const wikiRawPath = path.join(RAW_DIR, "wikipedia_extracts.jsonl");
  const wdRawPath = path.join(RAW_DIR, "wikidata_facts.json");
  if (!fs.existsSync(wikiRawPath) || !fs.existsSync(wdRawPath)) {
    throw new Error("Raw dataset snapshots missing. Run fetch_wikimedia_datasets.mjs first.");
  }

  const rawWikiBytes = fs.statSync(wikiRawPath).size;
  const rawWdBytes = fs.statSync(wdRawPath).size;
  const rawTotalBytes = rawWikiBytes + rawWdBytes;

  const seenUrls = new Set();
  const seenContentHashes = new Set();
  const documents = [];
  const chunks = [];
  const sourcesMap = new Map();
  let deduplicatedDocs = 0;
  let rejectedDocs = 0;
  let oldestRevision = null;
  let newestRevision = null;

  const wikiStats = await streamJsonl(wikiRawPath, (rec) => {
    if (!rec || typeof rec !== "object") {
      rejectedDocs++;
      return;
    }
    const category = String(rec.category || "").trim();
    const lang = rec.lang === "bn" ? "bn" : rec.lang === "en" ? "en" : "";
    const title = normalizeText(rec.title);
    const extract = normalizeText(rec.extract);
    const url = String(rec.fullurl || "").trim();

    const minExtractLen = category === "news_archive" ? 240 : 40;
    if (!VALID_CATEGORIES.has(category) || !lang || !title || extract.length < minExtractLen || !isSafeHttpsUrl(url)) {
      rejectedDocs++;
      return;
    }

    const contentHash = sha256Hex(`${lang}|${title.toLowerCase()}|${extract}`).slice(0, 16);
    if (seenUrls.has(url) || seenContentHashes.has(contentHash)) {
      deduplicatedDocs++;
      return;
    }
    seenUrls.add(url);
    seenContentHashes.add(contentHash);

    const revTs = rec.timestamp ? String(rec.timestamp) : null;
    if (revTs) {
      if (!oldestRevision || revTs < oldestRevision) oldestRevision = revTs;
      if (!newestRevision || revTs > newestRevision) newestRevision = revTs;
    }

    const datasetId = lang === "bn" ? "bnwiki_cc_by_sa_4" : "enwiki_cc_by_sa_4";
    const docId = `doc_${lang}_${rec.pageid || contentHash.slice(0, 10)}`;
    const entityId = normalizeEntityId(title);
    const sourceId = `src_${docId}`;

    sourcesMap.set(sourceId, {
      id: sourceId,
      datasetId,
      title,
      url,
      license: "CC BY-SA 4.0",
      attribution:
        lang === "bn"
          ? `Bengali Wikipedia contributors ("${title}"), CC BY-SA 4.0`
          : `English Wikipedia contributors ("${title}"), CC BY-SA 4.0`,
      revisionId: rec.revid ? String(rec.revid) : null,
      revisionTimestamp: revTs,
      retrievedAt: String(rec.fetchedAt || new Date().toISOString()),
    });

    documents.push({
      id: docId,
      entityId,
      category,
      language: lang,
      title,
      summary: extract.length <= 420 ? extract : extract.slice(0, 417).replace(/\s+\S*$/, "") + "…",
      contentHash,
      datasetId,
      sourceId,
      revisionTimestamp: revTs,
      charCount: extract.length,
    });

    const parts = chunkText(extract, 560, 140);
    parts.forEach((part, idx) => {
      chunks.push({
        id: `${docId}_c${idx}`,
        documentId: docId,
        entityId,
        category,
        language: lang,
        title,
        text: part,
        sourceId,
        datasetId,
        datasetVersion: DATASET_VERSION,
        revisionTimestamp: revTs,
        chunkIndex: idx,
        totalChunks: parts.length,
      });
    });
  });

  // Ingest Wikidata CC0 structured facts with full temporal, reference & resolved-unit metadata
  const wdRaw = JSON.parse(fs.readFileSync(wdRawPath, "utf8"));
  const factByKey = new Map();
  let deduplicatedFacts = 0;
  let quarantinedUnits = 0;

  for (const f of wdRaw.facts || []) {
    if (!VALID_CATEGORIES.has(f.category) || !f.entityId || !f.relation || !f.objectEn) continue;
    if (f.verification_status === "quarantined") continue;
    // Hard invariant: never ship unresolved Wikidata Q-ID unit references into runtime shards.
    if (f.unit && /^Q\d+$/.test(String(f.unit))) {
      quarantinedUnits++;
      continue;
    }
    const dedupKey = `${f.entityId}|${f.propertyId}|${String(f.objectEn).toLowerCase()}|${f.temporal_scope || "current_snapshot"}|${f.valid_until || ""}`;
    const existing = factByKey.get(dedupKey);
    if (existing) {
      deduplicatedFacts++;
      // Keep the version with explicit reference / preferred rank / newer valid_from
      const scoreNew = (f.has_explicit_reference ? 4 : 0) + (f.statement_rank === "preferred" ? 2 : 0) + (f.valid_from ? 1 : 0);
      const scoreOld = (existing.has_explicit_reference ? 4 : 0) + (existing.statement_rank === "preferred" ? 2 : 0) + (existing.valid_from ? 1 : 0);
      if (scoreNew <= scoreOld) continue;
    }
    const sourceId = `src_wd_${f.entityId}`;
    const modTs = f.modified_at || f.modified || null;
    if (!sourcesMap.has(sourceId)) {
      sourcesMap.set(sourceId, {
        id: sourceId,
        datasetId: "wikidata_cc0",
        title: `Wikidata ${f.subjectEn} (${f.entityId})`,
        url: isSafeHttpsUrl(f.sourceUrl) ? f.sourceUrl : `https://www.wikidata.org/wiki/${f.entityId}`,
        license: "CC0 1.0",
        attribution: `Wikidata contributors (${f.entityId}), CC0 1.0 Public Domain`,
        revisionId: null,
        revisionTimestamp: modTs,
        retrievedAt: String(f.retrieved_at || wdRaw.fetchedAt || new Date().toISOString()),
      });
    }
    factByKey.set(dedupKey, {
      id: `fact_${sha256Hex(dedupKey).slice(0, 12)}`,
      entityId: String(f.entityId),
      category: String(f.category),
      subject: normalizeText(f.subjectEn),
      subjectBn: normalizeText(f.subjectBn || f.subjectEn),
      relation: String(f.relation),
      propertyId: String(f.propertyId),
      object: normalizeText(f.objectEn),
      objectBn: normalizeText(f.objectBn || f.objectEn),
      unit: f.unit ? String(f.unit) : null,
      unitEntityId: f.unitEntityId ? String(f.unitEntityId) : null,
      unitLabelEn: f.unitLabelEn ? String(f.unitLabelEn) : null,
      unitLabelBn: f.unitLabelBn ? String(f.unitLabelBn) : null,
      sourceId,
      datasetId: "wikidata_cc0",
      modified: modTs,
      modified_at: modTs,
      retrieved_at: String(f.retrieved_at || wdRaw.fetchedAt || new Date().toISOString()),
      valid_from: f.valid_from ? String(f.valid_from) : null,
      valid_until: f.valid_until ? String(f.valid_until) : null,
      verification_status: f.verification_status || "verified_current",
      source_reference: isSafeHttpsUrl(f.source_reference) ? String(f.source_reference) : `https://www.wikidata.org/wiki/${f.entityId}`,
      has_explicit_reference: Boolean(f.has_explicit_reference),
      statement_rank: f.statement_rank ? String(f.statement_rank) : "normal",
      temporal_scope: f.temporal_scope || "current_snapshot",
    });
  }
  const facts = Array.from(factByKey.values());
  if (quarantinedUnits > 0) {
    console.log(`[ingest] Quarantined ${quarantinedUnits} facts with unresolved Q-ID units.`);
  }

  // Group into lazy-loaded category shards
  const shardManifestEntries = [];
  let totalUncompressedShardBytes = 0;
  let totalGzipShardBytes = 0;
  let totalBrotliShardBytes = 0;
  let totalZstdShardBytes = 0;
  let totalGzipMs = 0;
  let totalBrotliMs = 0;
  let totalZstdMs = 0;

  // Map Wikidata entities to category shard so getRelatedFacts works seamlessly offline
  const entityAliases = (wdRaw.entities || []).map((e) => ({
    entityId: e.entityId,
    category: e.category,
    labelEn: normalizeText(e.labelEn),
    labelBn: normalizeText(e.labelBn || ""),
    descEn: normalizeText(e.descEn || ""),
    descBn: normalizeText(e.descBn || ""),
  }));

  for (const category of Object.keys(CATEGORY_LABELS)) {
    const catDocs = documents.filter((d) => d.category === category);
    const catChunks = chunks.filter((c) => c.category === category);
    const catFacts = facts.filter((f) => f.category === category);
    const catEntities = entityAliases.filter((e) => e.category === category);
    const neededSourceIds = new Set([
      ...catDocs.map((d) => d.sourceId),
      ...catFacts.map((f) => f.sourceId),
    ]);
    const catSources = Array.from(neededSourceIds)
      .map((id) => sourcesMap.get(id))
      .filter(Boolean);

    const shardPayload = {
      schemaVersion: 1,
      datasetVersion: DATASET_VERSION,
      category,
      label: CATEGORY_LABELS[category],
      documents: catDocs,
      facts: catFacts,
      entities: catEntities,
      chunks: catChunks,
      sources: catSources,
    };

    const jsonBuf = Buffer.from(JSON.stringify(shardPayload), "utf8");
    const bench = measureCompression(category, jsonBuf);
    const gzFileName = `${category}.json.gz`;
    const gzPath = path.join(SHARDS_DIR, gzFileName);
    fs.writeFileSync(gzPath, bench.gzBuffer);

    totalUncompressedShardBytes += bench.uncompressedBytes;
    totalGzipShardBytes += bench.gzipBytes;
    totalBrotliShardBytes += bench.brotliBytes;
    totalZstdShardBytes += bench.zstdBytes;
    totalGzipMs += bench.gzipMs;
    totalBrotliMs += bench.brotliMs;
    totalZstdMs += bench.zstdMs;

    const keywords = Array.from(
      new Set([
        ...catDocs.map((d) => d.title.toLowerCase()),
        ...catEntities.flatMap((e) => [e.labelEn.toLowerCase(), e.labelBn.toLowerCase()]).filter(Boolean),
      ])
    ).slice(0, 80);

    shardManifestEntries.push({
      category,
      label: CATEGORY_LABELS[category],
      file: `shards/${gzFileName}`,
      compression: "gzip",
      uncompressedBytes: bench.uncompressedBytes,
      compressedBytes: bench.gzipBytes,
      sha256: sha256Hex(bench.gzBuffer),
      documentCount: catDocs.length,
      factCount: catFacts.length,
      chunkCount: catChunks.length,
      languages: Array.from(new Set(catDocs.map((d) => d.language))).sort(),
      keywords,
    });
  }

  const datasets = [
    {
      id: "enwiki_cc_by_sa_4",
      name: "English Wikipedia Curated Lead Extracts",
      source: "English Wikipedia (Wikimedia Foundation)",
      sourceUrl: "https://en.wikipedia.org/w/api.php",
      license: "CC BY-SA 4.0",
      attribution: "English Wikipedia contributors, CC BY-SA 4.0",
      language: "en",
      recordCount: documents.filter((d) => d.datasetId === "enwiki_cc_by_sa_4").length,
      coveragePeriod: `Historical–${COVERAGE_END_DATE}`,
      lastUpdated: newestRevision || COVERAGE_END_DATE,
    },
    {
      id: "bnwiki_cc_by_sa_4",
      name: "Bengali Wikipedia Curated Lead Extracts",
      source: "Bengali Wikipedia (Wikimedia Foundation)",
      sourceUrl: "https://bn.wikipedia.org/w/api.php",
      license: "CC BY-SA 4.0",
      attribution: "Bengali Wikipedia contributors, CC BY-SA 4.0",
      language: "bn",
      recordCount: documents.filter((d) => d.datasetId === "bnwiki_cc_by_sa_4").length,
      coveragePeriod: `Historical–${COVERAGE_END_DATE}`,
      lastUpdated: newestRevision || COVERAGE_END_DATE,
    },
    {
      id: "wikidata_cc0",
      name: "Wikidata Structured Entity Facts",
      source: "Wikidata (Wikimedia Foundation)",
      sourceUrl: "https://www.wikidata.org/w/api.php",
      license: "CC0 1.0",
      attribution: "Wikidata contributors, CC0 1.0 Public Domain",
      language: "en+bn",
      recordCount: facts.length,
      coveragePeriod: `Verified snapshot ${COVERAGE_END_DATE}`,
      lastUpdated: String(wdRaw.fetchedAt || COVERAGE_END_DATE),
    },
  ];

  const manifest = {
    schemaVersion: 1,
    datasetVersion: DATASET_VERSION,
    builtAt: new Date().toISOString(),
    coverageThrough: COVERAGE_END_DATE,
    oldestRevision,
    newestRevision,
    languages: ["en", "bn"],
    totalDocuments: documents.length,
    totalFacts: facts.length,
    totalChunks: chunks.length,
    totalSources: sourcesMap.size,
    totalUncompressedBytes: totalUncompressedShardBytes,
    totalCompressedBytes: totalGzipShardBytes,
    runtimeCompression: "gzip",
    notes: [
      "Encyclopedic summaries and structured facts only; not an exhaustive live news archive.",
      "Every shard is permanently bundled inside the app assets and verified via SHA-256.",
    ],
    datasets,
    shards: shardManifestEntries,
  };

  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
  const manifestSha256 = sha256Hex(manifestBuf);
  fs.writeFileSync(path.join(OUT_DIR, "manifest.json"), manifestBuf);

  // Generate pinned manifest SHA-256 module for runtime self-integrity verification (public digest, zero secrets)
  const pinModulePath = path.join(ROOT, "src/services/knowledge/builtin/manifestPin.ts");
  const pinSource = `/**
 * Auto-generated by scripts/builtin-knowledge/ingest_and_build.mjs.
 * Stores the public SHA-256 digest of the packaged built-in knowledge manifest
 * for runtime self-integrity verification. Contains NO secrets or keys.
 */

export const PINNED_MANIFEST_DATASET_VERSION = "${DATASET_VERSION}";
export const PINNED_MANIFEST_SHA256 = "${manifestSha256}";
`;
  fs.writeFileSync(pinModulePath, pinSource, "utf8");

  // Normalized export consumed by `build_sqlite.py`
  const normalizedBundle = {
    datasetVersion: DATASET_VERSION,
    datasets,
    sources: Array.from(sourcesMap.values()),
    documents,
    facts,
    entities: entityAliases,
    chunks,
  };
  const bundleBuf = Buffer.from(JSON.stringify(normalizedBundle), "utf8");
  fs.writeFileSync(path.join(BUILD_DIR, "normalized_bundle.json"), bundleBuf);

  const wholeBundleBench = measureCompression("normalized_bundle.json", bundleBuf);
  const buildElapsedMs = Number((performance.now() - buildStartMs).toFixed(2));

  const benchmark = {
    datasetVersion: DATASET_VERSION,
    builtAt: new Date().toISOString(),
    buildElapsedMs,
    ingestion: {
      rawLinesRead: wikiStats.lineNo,
      malformedLines: wikiStats.malformed,
      rejectedDocs,
      deduplicatedDocs,
      deduplicatedFacts,
      finalDocuments: documents.length,
      finalFacts: facts.length,
      finalChunks: chunks.length,
      finalSources: sourcesMap.size,
    },
    sizes: {
      rawWikipediaJsonlBytes: rawWikiBytes,
      rawWikidataJsonBytes: rawWdBytes,
      rawTotalBytes,
      rawTotalSha256: sha256Hex(Buffer.concat([fs.readFileSync(wikiRawPath), fs.readFileSync(wdRawPath)])),
      normalizedBundleBytes: bundleBuf.length,
      shardedUncompressedBytes: totalUncompressedShardBytes,
      shardedGzipBytes: totalGzipShardBytes,
      shardedBrotliBytes: totalBrotliShardBytes,
      shardedZstdBytes: totalZstdShardBytes,
      manifestBytes: manifestBuf.length,
      rawToShardedGzipRatio: Number((rawTotalBytes / Math.max(1, totalGzipShardBytes)).toFixed(2)),
      processedToShardedGzipRatio: Number((totalUncompressedShardBytes / Math.max(1, totalGzipShardBytes)).toFixed(2)),
      processedToShardedBrotliRatio: Number((totalUncompressedShardBytes / Math.max(1, totalBrotliShardBytes)).toFixed(2)),
      processedToShardedZstdRatio: Number((totalUncompressedShardBytes / Math.max(1, totalZstdShardBytes)).toFixed(2)),
      wholeBundle: {
        uncompressedBytes: wholeBundleBench.uncompressedBytes,
        gzipBytes: wholeBundleBench.gzipBytes,
        gzipRatio: wholeBundleBench.gzipRatio,
        brotliBytes: wholeBundleBench.brotliBytes,
        brotliRatio: wholeBundleBench.brotliRatio,
        zstdBytes: wholeBundleBench.zstdBytes,
        zstdRatio: wholeBundleBench.zstdRatio,
      },
    },
    compressionTimingMs: {
      shardedGzipMs: Number(totalGzipMs.toFixed(2)),
      shardedBrotliMs: Number(totalBrotliMs.toFixed(2)),
      shardedZstdMs: Number(totalZstdMs.toFixed(2)),
    },
    manifestSha256: sha256Hex(manifestBuf),
    shards: shardManifestEntries.map((s) => ({
      category: s.category,
      uncompressedBytes: s.uncompressedBytes,
      gzipBytes: s.compressedBytes,
      ratio: Number((s.uncompressedBytes / Math.max(1, s.compressedBytes)).toFixed(2)),
      sha256: s.sha256,
    })),
  };

  fs.writeFileSync(path.join(BUILD_DIR, "benchmark.json"), JSON.stringify(benchmark, null, 2), "utf8");
  console.log("[ingest] DONE:", JSON.stringify({
    docs: documents.length,
    facts: facts.length,
    chunks: chunks.length,
    rawTotalBytes,
    shardedGzipBytes: totalGzipShardBytes,
    shardedBrotliBytes: totalBrotliShardBytes,
    shardedZstdBytes: totalZstdShardBytes,
    rawToGzipRatio: benchmark.sizes.rawToShardedGzipRatio,
    buildElapsedMs,
  }, null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error("[ingest] FAILED:", err);
    process.exit(1);
  });
}
