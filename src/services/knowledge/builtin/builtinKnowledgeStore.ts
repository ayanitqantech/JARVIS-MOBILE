/**
 * Permanent, Read-Only Built-in Knowledge Asset Store.
 *
 * Security & performance invariants:
 * - Reads permanently packaged assets from `/knowledge/builtin/` (bundled in
 *   `public/` -> `dist/` -> `android/app/src/main/assets/public/`).
 * - COMPLETELY SEPARATE from temporary `knowledge_cache` — clearing user
 *   cache NEVER affects Built-in Knowledge.
 * - Lazy-loads per-category gzip shards with a strict 3-shard LRU cache so
 *   budget Android devices keep RAM usage tiny.
 * - Verifies SHA-256 checksums before trusting shard bytes.
 * - Handles missing or corrupted datasets gracefully (never throws on startup).
 */

import { PINNED_MANIFEST_SHA256 } from "./manifestPin";
import { sha256HexBytes } from "./sha256";
import type {
  BuiltinCategoryId,
  BuiltinCategoryShard,
  BuiltinDatasetManifest,
  BuiltinIntegrityReport,
  BuiltinShardVerification,
} from "./types";

export const BUILTIN_KNOWLEDGE_BASE_PATH = "/knowledge/builtin";
const MAX_CACHED_SHARDS_IN_RAM = 3;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export interface BuiltinAssetLoader {
  readBytes(relativePath: string, signal?: AbortSignal): Promise<Uint8Array>;
  gunzip?(compressed: Uint8Array): Promise<Uint8Array>;
}

export interface BuiltinKnowledgeStoreOptions {
  /** Override pinned manifest SHA-256 (pass `null` to skip self-hash pin in synthetic unit tests). */
  expectedManifestSha256?: string | null;
}

function createDefaultWebAssetLoader(basePath = BUILTIN_KNOWLEDGE_BASE_PATH): BuiltinAssetLoader {
  return {
    async readBytes(relativePath: string, signal?: AbortSignal): Promise<Uint8Array> {
      const cleanRel = relativePath.replace(/^\/+/, "");
      if (cleanRel.includes("..") || cleanRel.includes("\\")) {
        throw new Error("Invalid built-in knowledge asset path.");
      }
      const res = await fetch(`${basePath}/${cleanRel}`, {
        method: "GET",
        cache: "force-cache",
        signal,
      });
      if (!res.ok) {
        const err = new Error(`Asset unavailable (HTTP ${res.status}).`);
        (err as Error & { status?: number }).status = res.status;
        throw err;
      }
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    },
  };
}

async function defaultGunzipBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "undefined") {
    const stream = new DecompressionStream("gzip");
    const writer = stream.writable.getWriter();
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    await writer.write(copy);
    await writer.close();
    const reader = stream.readable.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        parts.push(value);
        total += value.byteLength;
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return merged;
  }
  throw new Error("Gzip decompression stream is unavailable in this environment.");
}

function isValidShardEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const e = entry as Record<string, unknown>;
  if (typeof e.category !== "string" || !e.category) return false;
  if (
    typeof e.file !== "string" ||
    !e.file.startsWith("shards/") ||
    e.file.includes("..") ||
    e.file.includes("\\")
  ) {
    return false;
  }
  if (typeof e.sha256 !== "string" || !SHA256_HEX_RE.test(e.sha256)) return false;
  if (typeof e.documentCount !== "number" || typeof e.factCount !== "number" || typeof e.chunkCount !== "number") {
    return false;
  }
  return true;
}

function validateManifestShape(raw: unknown): raw is BuiltinDatasetManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const m = raw as Record<string, unknown>;
  return (
    typeof m.datasetVersion === "string" &&
    Array.isArray(m.shards) &&
    m.shards.length > 0 &&
    m.shards.every(isValidShardEntry) &&
    Array.isArray(m.datasets) &&
    typeof m.totalDocuments === "number" &&
    typeof m.totalFacts === "number"
  );
}

function validateShardShape(
  raw: unknown,
  expectedCategory: BuiltinCategoryId
): raw is BuiltinCategoryShard {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const s = raw as Record<string, unknown>;
  return (
    s.category === expectedCategory &&
    Array.isArray(s.documents) &&
    Array.isArray(s.facts) &&
    Array.isArray(s.chunks) &&
    Array.isArray(s.sources)
  );
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export class BuiltinKnowledgeStore {
  private readonly loader: BuiltinAssetLoader;
  private readonly expectedManifestSha256: string | null;
  private manifest: BuiltinDatasetManifest | null = null;
  private manifestSha256: string | null = null;
  private manifestVerified: boolean | undefined = undefined;
  private manifestError: string | undefined = undefined;
  private manifestPromise: Promise<BuiltinDatasetManifest | null> | null = null;
  private readonly shardCache = new Map<BuiltinCategoryId, BuiltinCategoryShard>();
  private lastIntegrityReport: BuiltinIntegrityReport | null = null;
  private lastError: string | null = null;

  constructor(loader?: BuiltinAssetLoader, options?: BuiltinKnowledgeStoreOptions) {
    this.loader = loader ?? createDefaultWebAssetLoader();
    this.expectedManifestSha256 =
      options && "expectedManifestSha256" in options
        ? (options.expectedManifestSha256 ?? null)
        : PINNED_MANIFEST_SHA256;
  }

  getLastIntegrityReport(): BuiltinIntegrityReport | null {
    return this.lastIntegrityReport;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getLoadedShardCount(): number {
    return this.shardCache.size;
  }

  evictInMemoryShards(): void {
    this.shardCache.clear();
  }

  async loadManifest(signal?: AbortSignal): Promise<BuiltinDatasetManifest | null> {
    if (this.manifest) return this.manifest;
    if (this.manifestPromise) return this.manifestPromise;

    this.manifestPromise = (async () => {
      try {
        const bytes = await this.loader.readBytes("manifest.json", signal);
        const actualSha = await sha256HexBytes(bytes);
        this.manifestSha256 = actualSha;

        if (this.expectedManifestSha256 && actualSha !== this.expectedManifestSha256.toLowerCase()) {
          this.manifestVerified = false;
          this.manifestError = "Manifest SHA-256 checksum mismatch (possible tampering or version drift).";
          this.lastError = `Built-in knowledge manifest integrity check failed: ${this.manifestError}`;
          this.lastIntegrityReport = {
            state: "corrupted",
            verifiedAt: new Date().toISOString(),
            datasetVersion: null,
            manifestVerified: false,
            expectedManifestSha256: this.expectedManifestSha256,
            actualManifestSha256: actualSha,
            manifestError: this.manifestError,
            totalShards: 0,
            verifiedShards: 0,
            failedShards: [],
          };
          return null;
        }

        const parsed = JSON.parse(decodeUtf8(bytes)) as unknown;
        if (!validateManifestShape(parsed)) {
          this.manifestVerified = false;
          this.manifestError = "Manifest schema validation failed.";
          this.lastError = "Built-in knowledge manifest is malformed.";
          this.lastIntegrityReport = {
            state: "corrupted",
            verifiedAt: new Date().toISOString(),
            datasetVersion: null,
            manifestVerified: false,
            expectedManifestSha256: this.expectedManifestSha256,
            actualManifestSha256: actualSha,
            manifestError: this.manifestError,
            totalShards: 0,
            verifiedShards: 0,
            failedShards: [],
          };
          return null;
        }

        this.manifest = parsed;
        this.manifestVerified = this.expectedManifestSha256 ? true : undefined;
        this.manifestError = undefined;
        this.lastError = null;
        return parsed;
      } catch (err) {
        this.manifestVerified = false;
        this.manifestError = err instanceof Error ? err.message : "Manifest read error.";
        this.lastError =
          err instanceof Error ? "Built-in knowledge manifest is unavailable." : "Manifest read error.";
        return null;
      } finally {
        this.manifestPromise = null;
      }
    })();

    return this.manifestPromise;
  }

  private rememberShard(category: BuiltinCategoryId, shard: BuiltinCategoryShard): void {
    if (this.shardCache.has(category)) {
      this.shardCache.delete(category);
    }
    this.shardCache.set(category, shard);
    while (this.shardCache.size > MAX_CACHED_SHARDS_IN_RAM) {
      const oldestKey = this.shardCache.keys().next().value;
      if (!oldestKey) break;
      this.shardCache.delete(oldestKey);
    }
  }

  async loadShard(
    category: BuiltinCategoryId,
    options?: { signal?: AbortSignal; verifyHash?: boolean }
  ): Promise<BuiltinCategoryShard | null> {
    const cached = this.shardCache.get(category);
    if (cached && !options?.verifyHash) {
      // Refresh LRU position
      this.rememberShard(category, cached);
      return cached;
    }

    const manifest = await this.loadManifest(options?.signal);
    if (!manifest) return null;

    const entry = manifest.shards.find((s) => s.category === category);
    if (!entry) return null;

    try {
      const gzBytes = await this.loader.readBytes(entry.file, options?.signal);
      if (options?.verifyHash !== false && entry.sha256) {
        const actualHash = await sha256HexBytes(gzBytes);
        if (actualHash !== entry.sha256.toLowerCase()) {
          this.lastError = `Integrity mismatch detected for category "${category}".`;
          return null;
        }
      }
      const gunzip = this.loader.gunzip ?? defaultGunzipBytes;
      const rawJsonBytes = await gunzip(gzBytes);
      const parsed = JSON.parse(decodeUtf8(rawJsonBytes)) as unknown;
      if (!validateShardShape(parsed, category)) {
        this.lastError = `Malformed knowledge shard for category "${category}".`;
        return null;
      }
      this.rememberShard(category, parsed);
      return parsed;
    } catch {
      this.lastError = `Unable to load knowledge category "${category}".`;
      return null;
    }
  }

  async verifyAllShards(signal?: AbortSignal): Promise<BuiltinIntegrityReport> {
    const verifiedAt = new Date().toISOString();
    // Re-read raw manifest bytes on explicit integrity checks so post-load tampering is caught.
    this.manifest = null;
    const manifest = await this.loadManifest(signal);
    if (!manifest) {
      const isCorrupt =
        this.lastIntegrityReport?.state === "corrupted" ||
        Boolean(this.lastError?.includes("malformed")) ||
        Boolean(this.lastError?.includes("integrity check failed"));
      const report: BuiltinIntegrityReport = {
        state: isCorrupt ? "corrupted" : "missing",
        verifiedAt,
        datasetVersion: null,
        manifestVerified: this.manifestVerified ?? false,
        expectedManifestSha256: this.expectedManifestSha256,
        actualManifestSha256: this.manifestSha256,
        manifestError: this.manifestError ?? this.lastError ?? undefined,
        totalShards: 0,
        verifiedShards: 0,
        failedShards: [],
      };
      this.lastIntegrityReport = report;
      return report;
    }

    const failedShards: BuiltinShardVerification[] = [];
    let verifiedShards = 0;

    for (const entry of manifest.shards) {
      if (signal?.aborted) {
        throw new DOMException("Integrity check aborted.", "AbortError");
      }
      try {
        const gzBytes = await this.loader.readBytes(entry.file, signal);
        const actualSha256 = await sha256HexBytes(gzBytes);
        if (actualSha256 !== entry.sha256.toLowerCase()) {
          failedShards.push({
            category: entry.category,
            ok: false,
            expectedSha256: entry.sha256,
            actualSha256,
            error: "SHA-256 checksum mismatch.",
          });
          continue;
        }
        const gunzip = this.loader.gunzip ?? defaultGunzipBytes;
        const rawBytes = await gunzip(gzBytes);
        const parsed = JSON.parse(decodeUtf8(rawBytes)) as unknown;
        if (!validateShardShape(parsed, entry.category)) {
          failedShards.push({
            category: entry.category,
            ok: false,
            expectedSha256: entry.sha256,
            actualSha256,
            error: "Shard schema validation failed.",
          });
          continue;
        }
        verifiedShards += 1;
      } catch (err) {
        failedShards.push({
          category: entry.category,
          ok: false,
          expectedSha256: entry.sha256,
          actualSha256: null,
          error: err instanceof Error ? err.message : "Failed to read shard.",
        });
      }
    }

    const report: BuiltinIntegrityReport = {
      state:
        failedShards.length === 0
          ? "verified"
          : verifiedShards === 0 && failedShards.every((f) => f.actualSha256 === null)
            ? "missing"
            : "corrupted",
      verifiedAt,
      datasetVersion: manifest.datasetVersion,
      manifestVerified: this.manifestVerified,
      expectedManifestSha256: this.expectedManifestSha256,
      actualManifestSha256: this.manifestSha256,
      manifestError: this.manifestError,
      totalShards: manifest.shards.length,
      verifiedShards,
      failedShards,
    };
    this.lastIntegrityReport = report;
    return report;
  }
}

let defaultStore = new BuiltinKnowledgeStore();

export function getDefaultBuiltinKnowledgeStore(): BuiltinKnowledgeStore {
  return defaultStore;
}

export function setDefaultBuiltinKnowledgeStore(store: BuiltinKnowledgeStore): void {
  defaultStore = store;
}
