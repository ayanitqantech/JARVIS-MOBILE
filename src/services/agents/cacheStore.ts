/**
 * TTL-based in-memory cache for the JARVIS Mobile Agent Ecosystem.
 *
 * SQLite integration status (Phase 1):
 * DEFERRED — `src/services/storage/sqliteStore.ts` currently uses prefix matching
 * (`idbGetAllPrefix('kv:' + key)`) on web IndexedDB fallback and does not clear
 * `memSettings` or IDB `kv:` entries inside `clearAllDurableLocalData(uid)`.
 * Rather than forcing an unsafe integration or modifying `sqliteStore.ts` in
 * Phase 1, this cache defaults to a strictly UID-isolated in-memory fast path
 * and exposes an optional `AgentCacheBackingStore` interface for future safe
 * persistence once `sqliteStore.ts` is updated separately.
 */

export interface AgentCacheEntry<T = unknown> {
  readonly uid: string;
  readonly agentId: string;
  readonly key: string;
  readonly value: T;
  readonly storedAtMs: number;
  readonly expiresAtMs: number;
}

export interface AgentCacheLookupResult<T> {
  readonly value: T;
  readonly ageMs: number;
  readonly ttlMs: number;
  readonly expiresAtMs: number;
}

/**
 * Optional persistence adapter interface (deferred in Phase 1).
 * Implementations store serialized JSON envelopes keyed by the encoded composite key.
 */
export interface AgentCacheBackingStore {
  get(compositeKey: string): string | null;
  set(compositeKey: string, serialized: string): void;
  delete(compositeKey: string): void;
  clear(): void;
}

export interface AgentCacheStoreOptions {
  readonly maxEntries?: number;
  readonly nowMs?: () => number;
  readonly backingStore?: AgentCacheBackingStore;
}

const DEFAULT_MAX_ENTRIES = 200;

const SECRET_KEY_PATTERN =
  /(api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|oauth|secret|password|passcode|credential|authorization|bearer|cookie|private[-_]?key)/i;

const SECRET_VALUE_PATTERN =
  /(\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-or-v1-[0-9A-Za-z\-_]{12,}|sk-ant-[0-9A-Za-z\-_]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,}|hf_[0-9A-Za-z]{12,}|xi-[0-9A-Za-z\-_]{12,}|cf_[0-9A-Za-z\-_]{12,})\b|Bearer\s+[A-Za-z0-9\-._~+/=]{12,}|-----BEGIN\s+(RSA|EC|OPENSSH|PRIVATE)\s+KEY-----)/i;

/**
 * Length-prefixed composite key prevents delimiter-injection collisions
 * between different users, agent IDs, or cache keys (e.g., containing `:`).
 */
function buildCompositeKey(uid: string, agentId: string, key: string): string {
  return `${uid.length}:${uid}|${agentId.length}:${agentId}|${key.length}:${key}`;
}

function validateSegment(value: string, label: string): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  // Return exact trimmed? Preserve exact uid/key bytes after rejecting empty/whitespace-only.
  if (label === "uid" || label === "agentId") {
    return value.trim();
  }
  return value;
}

function containsPotentialSecret(key: string, serializedValue: string): boolean {
  if (SECRET_KEY_PATTERN.test(key)) return true;
  if (SECRET_VALUE_PATTERN.test(serializedValue)) return true;
  return false;
}

function safeParseEnvelope<T>(
  raw: string,
  expectedUid: string,
  expectedAgentId: string,
  expectedKey: string
): AgentCacheEntry<T> | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AgentCacheEntry<T>>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.uid !== expectedUid ||
      parsed.agentId !== expectedAgentId ||
      parsed.key !== expectedKey ||
      typeof parsed.storedAtMs !== "number" ||
      !Number.isFinite(parsed.storedAtMs) ||
      typeof parsed.expiresAtMs !== "number" ||
      !Number.isFinite(parsed.expiresAtMs) ||
      parsed.expiresAtMs <= parsed.storedAtMs ||
      !("value" in parsed)
    ) {
      return null;
    }
    return parsed as AgentCacheEntry<T>;
  } catch {
    return null;
  }
}

export class AgentCacheStore {
  private readonly entries = new Map<string, string>();
  private readonly maxEntries: number;
  private readonly nowMs: () => number;
  private readonly backingStore?: AgentCacheBackingStore;

  constructor(options: AgentCacheStoreOptions = {}) {
    this.maxEntries =
      typeof options.maxEntries === "number" &&
      Number.isInteger(options.maxEntries) &&
      options.maxEntries > 0
        ? options.maxEntries
        : DEFAULT_MAX_ENTRIES;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.backingStore = options.backingStore;
  }

  get size(): number {
    return this.entries.size;
  }

  set<T>(
    uid: string,
    agentId: string,
    key: string,
    value: T,
    ttlMs: number
  ): boolean {
    const safeUid = validateSegment(uid, "uid");
    const safeAgentId = validateSegment(agentId, "agentId");
    const safeKey = validateSegment(key, "key");
    if (!safeUid || !safeAgentId || !safeKey) return false;
    if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
      return false;
    }

    let serializedValue: string;
    try {
      serializedValue = JSON.stringify(value);
      if (serializedValue === undefined) return false;
    } catch {
      return false;
    }

    // Refuse to cache credentials, API keys, or bearer tokens.
    if (containsPotentialSecret(safeKey, serializedValue)) {
      return false;
    }

    const now = this.nowMs();
    const envelope: AgentCacheEntry<T> = {
      uid: safeUid,
      agentId: safeAgentId,
      key: safeKey,
      value: JSON.parse(serializedValue) as T,
      storedAtMs: now,
      expiresAtMs: now + ttlMs,
    };

    const serializedEnvelope = JSON.stringify(envelope);
    const compositeKey = buildCompositeKey(safeUid, safeAgentId, safeKey);

    if (this.entries.has(compositeKey)) {
      this.entries.delete(compositeKey);
    } else if (this.entries.size >= this.maxEntries) {
      this.pruneExpired();
      if (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey !== undefined) {
          this.deleteCompositeKey(oldestKey);
        }
      }
    }

    this.entries.set(compositeKey, serializedEnvelope);
    if (this.backingStore) {
      try {
        this.backingStore.set(compositeKey, serializedEnvelope);
      } catch {
        // Backing store failure should not break in-memory cache operation.
      }
    }
    return true;
  }

  get<T>(
    uid: string,
    agentId: string,
    key: string
  ): AgentCacheLookupResult<T> | null {
    const safeUid = validateSegment(uid, "uid");
    const safeAgentId = validateSegment(agentId, "agentId");
    const safeKey = validateSegment(key, "key");
    if (!safeUid || !safeAgentId || !safeKey) return null;

    const compositeKey = buildCompositeKey(safeUid, safeAgentId, safeKey);
    let raw = this.entries.get(compositeKey) ?? null;

    if (raw === null && this.backingStore) {
      try {
        raw = this.backingStore.get(compositeKey);
      } catch {
        raw = null;
      }
      if (raw !== null) {
        this.entries.set(compositeKey, raw);
      }
    }

    if (raw === null) return null;

    const entry = safeParseEnvelope<T>(raw, safeUid, safeAgentId, safeKey);
    if (!entry) {
      // Remove corrupted entry cleanly.
      this.deleteCompositeKey(compositeKey);
      return null;
    }

    const now = this.nowMs();
    if (now >= entry.expiresAtMs) {
      this.deleteCompositeKey(compositeKey);
      return null;
    }

    // Refresh insertion order for LRU behavior.
    this.entries.delete(compositeKey);
    this.entries.set(compositeKey, raw);

    return {
      value: entry.value,
      ageMs: Math.max(0, now - entry.storedAtMs),
      ttlMs: Math.max(0, entry.expiresAtMs - entry.storedAtMs),
      expiresAtMs: entry.expiresAtMs,
    };
  }

  delete(uid: string, agentId: string, key: string): boolean {
    const safeUid = validateSegment(uid, "uid");
    const safeAgentId = validateSegment(agentId, "agentId");
    const safeKey = validateSegment(key, "key");
    if (!safeUid || !safeAgentId || !safeKey) return false;
    return this.deleteCompositeKey(buildCompositeKey(safeUid, safeAgentId, safeKey));
  }

  invalidateAgent(uid: string, agentId: string): number {
    const safeUid = validateSegment(uid, "uid");
    const safeAgentId = validateSegment(agentId, "agentId");
    if (!safeUid || !safeAgentId) return 0;
    const prefix = `${safeUid.length}:${safeUid}|${safeAgentId.length}:${safeAgentId}|`;
    return this.deleteByPrefix(prefix);
  }

  invalidateUser(uid: string): number {
    const safeUid = validateSegment(uid, "uid");
    if (!safeUid) return 0;
    const prefix = `${safeUid.length}:${safeUid}|`;
    return this.deleteByPrefix(prefix);
  }

  pruneExpired(): number {
    const now = this.nowMs();
    let removed = 0;
    for (const [compositeKey, raw] of Array.from(this.entries.entries())) {
      try {
        const parsed = JSON.parse(raw) as { expiresAtMs?: unknown };
        if (
          typeof parsed?.expiresAtMs !== "number" ||
          !Number.isFinite(parsed.expiresAtMs) ||
          now >= parsed.expiresAtMs
        ) {
          this.deleteCompositeKey(compositeKey);
          removed += 1;
        }
      } catch {
        this.deleteCompositeKey(compositeKey);
        removed += 1;
      }
    }
    return removed;
  }

  clear(): void {
    this.entries.clear();
    if (this.backingStore) {
      try {
        this.backingStore.clear();
      } catch {
        // ignore backing store error on clear
      }
    }
  }

  private deleteCompositeKey(compositeKey: string): boolean {
    const existed = this.entries.delete(compositeKey);
    if (this.backingStore) {
      try {
        this.backingStore.delete(compositeKey);
      } catch {
        // ignore backing store error on delete
      }
    }
    return existed;
  }

  private deleteByPrefix(prefix: string): number {
    let removed = 0;
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.deleteCompositeKey(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export function createAgentCacheStore(
  options?: AgentCacheStoreOptions
): AgentCacheStore {
  return new AgentCacheStore(options);
}
