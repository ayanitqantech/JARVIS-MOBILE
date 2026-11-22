import type { LocalMemoryItem, MemoryCategory } from "../types/jarvis";
import {
  byteLengthUtf8,
  getMemoryLimitsConfig,
  readAccountJson,
  writeAccountJson,
} from "./localAccountStore";

const VALID_CATEGORIES: ReadonlySet<MemoryCategory> = new Set([
  "preference",
  "fact",
  "project",
  "workflow",
  "instruction",
  "note",
]);

const SENSITIVE_MEMORY_PATTERNS: RegExp[] = [
  /\b(AIza[0-9A-Za-z\-_]{12,}|gsk_[0-9A-Za-z]{12,}|sk-[0-9A-Za-z\-_]{12,}|sk_[0-9A-Za-z\-_]{12,})\b/,
  /Bearer\s+[A-Za-z0-9\-._~+/=]{12,}/i,
  /-----BEGIN\s+(RSA|EC|OPENSSH|PRIVATE)\s+KEY-----/i,
  /\b\d{3}-\d{2}-\d{4}\b/, // SSN pattern
  /\b(?:\d[ -]*?){13,16}\b/, // Payment card pattern
  /\b(password|passcode|pin|secret_key|oauth_token)\s*[:=]\s*\S+/i,
];

export function containsSensitiveSecretOrPii(text: string): boolean {
  return SENSITIVE_MEMORY_PATTERNS.some((re) => re.test(text));
}

function normalizeForComparison(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text: string): string[] {
  return Array.from(
    new Set(
      normalizeForComparison(text)
        .split(" ")
        .filter((t) => t.length >= 2)
    )
  );
}

function tokenJaccard(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let overlap = 0;
  for (const item of setA) {
    if (setB.has(item)) overlap += 1;
  }
  const union = setA.size + setB.size - overlap;
  return union > 0 ? overlap / union : 0;
}

function isDuplicateContent(
  existingItems: LocalMemoryItem[],
  candidateContent: string,
  ignoreId?: string
): LocalMemoryItem | null {
  const normCandidate = normalizeForComparison(candidateContent);
  const candidateTokens = tokenize(candidateContent);
  for (const item of existingItems) {
    if (ignoreId && item.id === ignoreId) continue;
    const normItem = normalizeForComparison(item.content);
    if (normItem === normCandidate) return item;
    if (
      candidateTokens.length >= 4 &&
      tokenJaccard(candidateTokens, tokenize(item.content)) >= 0.85
    ) {
      return item;
    }
  }
  return null;
}

function enforceMemoryBounds(
  uid: string,
  items: LocalMemoryItem[]
): LocalMemoryItem[] {
  const limits = getMemoryLimitsConfig(uid);
  const now = Date.now();

  // Remove expired entries first
  let active = items.filter(
    (item) =>
      item &&
      item.uid === uid &&
      typeof item.content === "string" &&
      item.content.trim().length > 0 &&
      (item.expiresAtMs === null || item.expiresAtMs > now)
  );

  // Evict oldest unpinned entries until both maxItems and maxTotalBytes are satisfied
  const sortEvictionOrder = (a: LocalMemoryItem, b: LocalMemoryItem) => {
    if (a.pinned !== b.pinned) return a.pinned ? 1 : -1;
    return a.updatedAtMs - b.updatedAtMs;
  };

  while (active.length > limits.maxItems) {
    const sorted = [...active].sort(sortEvictionOrder);
    const victim = sorted[0];
    if (!victim) break;
    active = active.filter((m) => m.id !== victim.id);
  }

  while (
    active.length > 0 &&
    byteLengthUtf8(JSON.stringify(active)) > limits.maxTotalBytes
  ) {
    const sorted = [...active].sort(sortEvictionOrder);
    const victim = sorted[0];
    if (!victim) break;
    active = active.filter((m) => m.id !== victim.id);
  }

  return active;
}

export function listMemories(uid: string): LocalMemoryItem[] {
  const raw = readAccountJson<LocalMemoryItem[]>(uid, "memories", []);
  if (!Array.isArray(raw)) return [];
  const cleaned = enforceMemoryBounds(uid, raw);
  if (cleaned.length !== raw.length) {
    writeAccountJson(uid, "memories", cleaned);
  }
  return [...cleaned].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.updatedAtMs - a.updatedAtMs;
  });
}

export function createMemory(
  uid: string,
  input: {
    content: string;
    category?: MemoryCategory;
    source?: "explicit" | "auto_suggested";
    pinned?: boolean;
    ttlDays?: number | null;
  }
): { item: LocalMemoryItem; deduplicated: boolean } {
  const cleanContent = input.content.trim().slice(0, 500);
  if (!cleanContent) {
    throw new Error("Memory content cannot be empty.");
  }
  if (containsSensitiveSecretOrPii(cleanContent)) {
    throw new Error(
      "Sensitive credentials, API keys, or restricted personal numbers cannot be saved into JARVIS memory."
    );
  }

  const category: MemoryCategory =
    input.category && VALID_CATEGORIES.has(input.category)
      ? input.category
      : "note";

  const current = listMemories(uid);
  const existingDup = isDuplicateContent(current, cleanContent);
  if (existingDup) {
    const updated: LocalMemoryItem = {
      ...existingDup,
      updatedAtMs: Date.now(),
      pinned: input.pinned ?? existingDup.pinned,
    };
    const next = enforceMemoryBounds(
      uid,
      current.map((m) => (m.id === existingDup.id ? updated : m))
    );
    writeAccountJson(uid, "memories", next);
    return { item: updated, deduplicated: true };
  }

  const limits = getMemoryLimitsConfig(uid);
  const effectiveTtlDays =
    input.ttlDays !== undefined ? input.ttlDays : limits.defaultTtlDays;
  const now = Date.now();
  const expiresAtMs =
    typeof effectiveTtlDays === "number" && effectiveTtlDays > 0
      ? now + effectiveTtlDays * 24 * 60 * 60 * 1000
      : null;

  const newItem: LocalMemoryItem = {
    id: `mem_${now}_${Math.random().toString(36).slice(2, 7)}`,
    uid,
    category,
    content: cleanContent,
    keywords: tokenize(cleanContent).slice(0, 12),
    source: input.source || "explicit",
    pinned: Boolean(input.pinned),
    createdAtMs: now,
    updatedAtMs: now,
    expiresAtMs,
  };

  const next = enforceMemoryBounds(uid, [newItem, ...current]);
  writeAccountJson(uid, "memories", next);
  return { item: newItem, deduplicated: false };
}

export function updateMemory(
  uid: string,
  memoryId: string,
  patch: {
    content?: string;
    category?: MemoryCategory;
    pinned?: boolean;
    ttlDays?: number | null;
  }
): LocalMemoryItem {
  const current = listMemories(uid);
  const target = current.find((m) => m.id === memoryId && m.uid === uid);
  if (!target) {
    throw new Error("Memory entry not found for this account.");
  }

  let nextContent = target.content;
  if (typeof patch.content === "string") {
    const trimmed = patch.content.trim().slice(0, 500);
    if (!trimmed) {
      throw new Error("Memory content cannot be empty.");
    }
    if (containsSensitiveSecretOrPii(trimmed)) {
      throw new Error(
        "Sensitive credentials, API keys, or restricted personal numbers cannot be saved into JARVIS memory."
      );
    }
    if (isDuplicateContent(current, trimmed, memoryId)) {
      throw new Error("A duplicate memory already exists.");
    }
    nextContent = trimmed;
  }

  const now = Date.now();
  const nextExpires =
    patch.ttlDays === undefined
      ? target.expiresAtMs
      : patch.ttlDays && patch.ttlDays > 0
        ? now + patch.ttlDays * 24 * 60 * 60 * 1000
        : null;

  const updated: LocalMemoryItem = {
    ...target,
    content: nextContent,
    category:
      patch.category && VALID_CATEGORIES.has(patch.category)
        ? patch.category
        : target.category,
    pinned: typeof patch.pinned === "boolean" ? patch.pinned : target.pinned,
    keywords: tokenize(nextContent).slice(0, 12),
    updatedAtMs: now,
    expiresAtMs: nextExpires,
  };

  const next = enforceMemoryBounds(
    uid,
    current.map((m) => (m.id === memoryId ? updated : m))
  );
  writeAccountJson(uid, "memories", next);
  return updated;
}

export function deleteMemory(uid: string, memoryId: string): LocalMemoryItem[] {
  const current = listMemories(uid);
  const next = current.filter((m) => m.id !== memoryId);
  writeAccountJson(uid, "memories", next);
  return next;
}

export function clearMemories(uid: string): void {
  writeAccountJson(uid, "memories", []);
}

export function purgeExpiredMemories(uid: string): number {
  const raw = readAccountJson<LocalMemoryItem[]>(uid, "memories", []);
  const before = Array.isArray(raw) ? raw.length : 0;
  const afterList = listMemories(uid);
  return Math.max(before - afterList.length, 0);
}

export function searchMemories(
  uid: string,
  query: string,
  limit = 4,
  categoryFilter?: MemoryCategory | "all"
): LocalMemoryItem[] {
  const all = listMemories(uid).filter((m) =>
    !categoryFilter || categoryFilter === "all" ? true : m.category === categoryFilter
  );
  if (all.length === 0) return [];

  const q = query.trim();
  if (!q) {
    return all.slice(0, limit);
  }

  const qTokens = tokenize(q);
  const qLower = q.toLowerCase();

  const scored = all.map((item) => {
    const contentLower = item.content.toLowerCase();
    let score = 0;

    if (contentLower.includes(qLower)) {
      score += 10;
    }
    for (const token of qTokens) {
      if (item.keywords.includes(token)) {
        score += 4;
      } else if (contentLower.includes(token)) {
        score += 2;
      }
    }
    if (item.pinned) score += 1.5;
    if (item.category === "preference" || item.category === "instruction") {
      score += 0.5;
    }

    return { item, score };
  });

  // For retrieval into AI prompts, only inject items with positive lexical match OR pinned items when prompt is conversational
  return scored
    .filter((entry) => entry.score >= 2 || (entry.item.pinned && qTokens.length > 0))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.item.updatedAtMs - a.item.updatedAtMs;
    })
    .slice(0, limit)
    .map((entry) => entry.item);
}

const EXPLICIT_REMEMBER_PATTERNS: Array<{
  regex: RegExp;
  category: MemoryCategory;
}> = [
  {
    regex: /\b(?:please\s+)?remember\s+that\s+(.{6,240})/i,
    category: "fact",
  },
  {
    regex: /\b(?:my\s+preference\s+is|i\s+prefer)\s+(.{4,200})/i,
    category: "preference",
  },
  {
    regex: /\b(?:always\s+call\s+me|my\s+name\s+is)\s+(.{2,80})/i,
    category: "preference",
  },
  {
    regex: /\b(?:save\s+to\s+memory|note\s+that)\s*[:\-]?\s*(.{6,240})/i,
    category: "note",
  },
];

/**
 * Only saves explicit user-directed memory cues when enabled.
 * Never saves every conversation automatically and blocks secrets/PII.
 */
export function maybeExtractSafeMemoryFromTurn(
  uid: string,
  userMessage: string
): LocalMemoryItem | null {
  const limits = getMemoryLimitsConfig(uid);
  if (!limits.autoExtractExplicitCues) return null;

  const trimmed = userMessage.trim();
  if (!trimmed || trimmed.length > 600) return null;

  for (const rule of EXPLICIT_REMEMBER_PATTERNS) {
    const match = trimmed.match(rule.regex);
    if (match?.[1]) {
      const candidate = match[1].split(/[.!?\n]/)[0]?.trim() || "";
      if (candidate.length < 4 || containsSensitiveSecretOrPii(candidate)) {
        return null;
      }
      try {
        const res = createMemory(uid, {
          content: candidate,
          category: rule.category,
          source: "auto_suggested",
        });
        return res.item;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function replaceAllMemoriesForRestore(
  uid: string,
  items: LocalMemoryItem[]
): LocalMemoryItem[] {
  const sanitized = items
    .filter(
      (item) =>
        item &&
        typeof item.content === "string" &&
        item.content.trim().length > 0 &&
        !containsSensitiveSecretOrPii(item.content)
    )
    .map((item) => ({
      ...item,
      uid, // Rebind strictly to validated target UID
      content: item.content.trim().slice(0, 500),
      keywords: tokenize(item.content).slice(0, 12),
    }));
  const bounded = enforceMemoryBounds(uid, sanitized);
  writeAccountJson(uid, "memories", bounded);
  return bounded;
}
