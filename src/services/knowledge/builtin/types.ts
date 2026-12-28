/**
 * Hybrid Built-in Knowledge Types & Contracts.
 * Zero dependency on React, DOM, Firebase, or Node APIs (Capacitor-safe).
 */

export type BuiltinCategoryId =
  | "mathematics"
  | "science"
  | "computer_science"
  | "ai_technology"
  | "bangladesh"
  | "world"
  | "language"
  | "education"
  | "news_archive";

export type BuiltinLanguage = "en" | "bn";

export interface BuiltinDatasetDescriptor {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly sourceUrl: string;
  readonly license: string;
  readonly attribution: string;
  readonly language: string;
  readonly recordCount: number;
  readonly coveragePeriod: string;
  readonly lastUpdated: string;
}

export interface BuiltinShardManifestEntry {
  readonly category: BuiltinCategoryId;
  readonly label: string;
  readonly file: string;
  readonly compression: "gzip";
  readonly uncompressedBytes: number;
  readonly compressedBytes: number;
  readonly sha256: string;
  readonly documentCount: number;
  readonly factCount: number;
  readonly chunkCount: number;
  readonly languages: readonly BuiltinLanguage[];
  readonly keywords: readonly string[];
}

export interface BuiltinDatasetManifest {
  readonly schemaVersion: number;
  readonly datasetVersion: string;
  readonly builtAt: string;
  readonly coverageThrough: string;
  readonly oldestRevision: string | null;
  readonly newestRevision: string | null;
  readonly languages: readonly BuiltinLanguage[];
  readonly totalDocuments: number;
  readonly totalFacts: number;
  readonly totalChunks: number;
  readonly totalSources: number;
  readonly totalUncompressedBytes: number;
  readonly totalCompressedBytes: number;
  readonly runtimeCompression: "gzip";
  readonly notes: readonly string[];
  readonly datasets: readonly BuiltinDatasetDescriptor[];
  readonly shards: readonly BuiltinShardManifestEntry[];
}

export type FactVerificationStatus =
  | "verified_current"
  | "verified_historical"
  | "unverified"
  | "quarantined";

export type FactTemporalScope =
  | "current_snapshot"
  | "historical"
  | "timeless";

export interface StructuredFactRecord {
  readonly id: string;
  readonly entityId: string;
  readonly category: BuiltinCategoryId;
  readonly subject: string;
  readonly subjectBn: string;
  readonly relation: string;
  readonly propertyId: string;
  readonly object: string;
  readonly objectBn: string;
  readonly unit: string | null;
  readonly unitEntityId?: string | null;
  readonly unitLabelEn?: string | null;
  readonly unitLabelBn?: string | null;
  readonly sourceId: string;
  readonly datasetId: string;
  readonly modified: string | null;
  readonly modified_at?: string | null;
  readonly retrieved_at?: string | null;
  readonly valid_from?: string | null;
  readonly valid_until?: string | null;
  readonly verification_status?: FactVerificationStatus;
  readonly source_reference?: string | null;
  readonly has_explicit_reference?: boolean;
  readonly statement_rank?: string | null;
  readonly temporal_scope?: FactTemporalScope;
}

export interface BuiltinEntityAlias {
  readonly entityId: string;
  readonly category: BuiltinCategoryId;
  readonly labelEn: string;
  readonly labelBn: string;
  readonly descEn: string;
  readonly descBn: string;
}

export interface CompactTextDocument {
  readonly id: string;
  readonly entityId: string;
  readonly category: BuiltinCategoryId;
  readonly language: BuiltinLanguage;
  readonly title: string;
  readonly summary: string;
  readonly contentHash: string;
  readonly datasetId: string;
  readonly sourceId: string;
  readonly revisionTimestamp: string | null;
  readonly charCount: number;
}

export interface SemanticKnowledgeChunk {
  readonly id: string;
  readonly documentId: string;
  readonly entityId: string;
  readonly category: BuiltinCategoryId;
  readonly language: BuiltinLanguage;
  readonly title: string;
  readonly text: string;
  readonly sourceId: string;
  readonly datasetId: string;
  readonly datasetVersion: string;
  readonly revisionTimestamp: string | null;
  readonly chunkIndex: number;
  readonly totalChunks: number;
}

export interface BuiltinSourceRecord {
  readonly id: string;
  readonly datasetId: string;
  readonly title: string;
  readonly url: string;
  readonly license: string;
  readonly attribution: string;
  readonly revisionId: string | null;
  readonly revisionTimestamp: string | null;
  readonly retrievedAt: string;
}

export interface BuiltinCategoryShard {
  readonly schemaVersion: number;
  readonly datasetVersion: string;
  readonly category: BuiltinCategoryId;
  readonly label: string;
  readonly documents: readonly CompactTextDocument[];
  readonly facts: readonly StructuredFactRecord[];
  readonly entities: readonly BuiltinEntityAlias[];
  readonly chunks: readonly SemanticKnowledgeChunk[];
  readonly sources: readonly BuiltinSourceRecord[];
}

export type BuiltinIntegrityState =
  | "unverified"
  | "verified"
  | "corrupted"
  | "missing"
  | "error";

export interface BuiltinShardVerification {
  readonly category: BuiltinCategoryId;
  readonly ok: boolean;
  readonly expectedSha256: string;
  readonly actualSha256: string | null;
  readonly error?: string;
}

export interface BuiltinIntegrityReport {
  readonly state: BuiltinIntegrityState;
  readonly verifiedAt: string;
  readonly datasetVersion: string | null;
  readonly manifestVerified?: boolean;
  readonly expectedManifestSha256?: string | null;
  readonly actualManifestSha256?: string | null;
  readonly manifestError?: string;
  readonly totalShards: number;
  readonly verifiedShards: number;
  readonly failedShards: readonly BuiltinShardVerification[];
}

export interface BuiltinDatasetStatus {
  readonly available: boolean;
  readonly offlineReady: boolean;
  readonly state: BuiltinIntegrityState;
  readonly datasetVersion: string | null;
  readonly coverageThrough: string | null;
  readonly lastUpdated: string | null;
  readonly languages: readonly BuiltinLanguage[];
  readonly categories: readonly {
    readonly id: BuiltinCategoryId;
    readonly label: string;
    readonly documents: number;
    readonly facts: number;
    readonly chunks: number;
    readonly compressedBytes: number;
  }[];
  readonly totalDocuments: number;
  readonly totalFacts: number;
  readonly totalChunks: number;
  readonly totalCompressedBytes: number;
  readonly totalUncompressedBytes: number;
  readonly datasets: readonly BuiltinDatasetDescriptor[];
  readonly loadedShardsInMemory: number;
  readonly lastIntegrityCheck: BuiltinIntegrityReport | null;
  readonly error?: string;
}

export interface KnowledgeSearchOptions {
  readonly categories?: readonly BuiltinCategoryId[];
  readonly language?: BuiltinLanguage | "mixed" | "auto";
  readonly entityId?: string;
  readonly limit?: number;
  readonly maxFacts?: number;
  readonly signal?: AbortSignal;
}

export interface RetrievedChunkHit {
  readonly chunk: SemanticKnowledgeChunk;
  readonly score: number;
  readonly source: BuiltinSourceRecord | null;
}

export interface RetrievedFactHit {
  readonly fact: StructuredFactRecord;
  readonly score: number;
  readonly source: BuiltinSourceRecord | null;
}

export interface BuiltinKnowledgeSearchResult {
  readonly ok: boolean;
  readonly query: string;
  readonly language: BuiltinLanguage;
  readonly categoriesSearched: readonly BuiltinCategoryId[];
  readonly chunks: readonly RetrievedChunkHit[];
  readonly facts: readonly RetrievedFactHit[];
  readonly datasetVersion: string | null;
  readonly latencyMs: number;
  readonly error?: string;
}

export type KnowledgeSourceTier =
  | "builtin"
  | "local_cache"
  | "cloud_gateway"
  | "live_web";

export interface KnowledgeGatewayQuery {
  readonly query: string;
  readonly uid?: string;
  readonly language?: BuiltinLanguage | "bilingual";
  readonly limit?: number;
  readonly isOnline?: boolean;
  readonly signal?: AbortSignal;
}

export interface KnowledgeProviderHealth {
  readonly tier: KnowledgeSourceTier;
  readonly name: string;
  readonly enabled: boolean;
  readonly availableOffline: boolean;
  readonly note?: string;
}

export interface BuiltInKnowledgeProviderContract {
  readonly tier: "builtin";
  search(query: KnowledgeGatewayQuery): Promise<BuiltinKnowledgeSearchResult>;
  getStatus(): Promise<BuiltinDatasetStatus>;
  verifyIntegrity(): Promise<BuiltinIntegrityReport>;
}

export interface LocalKnowledgeProviderContract {
  readonly tier: "local_cache";
  search(query: KnowledgeGatewayQuery): Promise<{
    ok: boolean;
    hasStale: boolean;
    items: readonly {
      title: string;
      url: string;
      snippet: string;
      source: string;
      retrievedAt?: string;
      publishedAt?: string;
      isCached: true;
    }[];
  }>;
}

/** Contract-only placeholder for a future Cloudflare R2/D1/Worker Cloud Knowledge Gateway. */
export interface CloudKnowledgeProviderContract {
  readonly tier: "cloud_gateway";
  readonly enabled: false;
  search(query: KnowledgeGatewayQuery): Promise<{
    ok: false;
    reason: "disabled_not_provisioned";
  }>;
  getHealth(): KnowledgeProviderHealth;
}

export interface LiveWebSearchProviderContract {
  readonly tier: "live_web";
  search(query: KnowledgeGatewayQuery): Promise<{
    ok: boolean;
    summaryText: string;
    items: readonly {
      title: string;
      url: string;
      snippet: string;
      source: string;
      publishedAt?: string;
      retrievedAt?: string;
    }[];
  }>;
}
