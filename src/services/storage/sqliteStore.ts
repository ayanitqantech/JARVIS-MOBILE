import { Capacitor } from "@capacitor/core";
import { CapacitorSQLite, SQLiteConnection, type SQLiteDBConnection } from "@capacitor-community/sqlite";
import type { ChatMessage, ConversationThread } from "../../types/jarvis";

const DB_NAME = "jarvis_mobile_local_v1";
const DB_VERSION = 1;
const IDB_NAME = "jarvis_sqlite_web_fallback_v1";
const IDB_VERSION = 1;

export interface SavedItemRecord {
  id: string;
  uid: string;
  kind: "note" | "snippet" | "prompt" | "image_ref";
  title: string;
  content: string;
  createdAtMs: number;
  updatedAtMs: number;
  deleted?: boolean;
}

export interface SyncQueueItem {
  id: string;
  uid: string;
  entityType: "thread" | "message" | "settings" | "saved_item";
  entityId: string;
  operation: "upsert" | "delete";
  payloadJson: string;
  createdAtMs: number;
  attempts: number;
}

export interface DurableStorageStats {
  backend: "capacitor_sqlite" | "indexeddb_web" | "memory";
  threadsCount: number;
  messagesCount: number;
  savedItemsCount: number;
  pendingSyncCount: number;
  estimatedBytes: number;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_conv_uid_updated ON conversations(uid, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  timestamp_label TEXT NOT NULL,
  meta_json TEXT,
  created_at_ms INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_msg_thread ON messages(uid, thread_id, created_at_ms ASC);

CREATE TABLE IF NOT EXISTS kv_settings (
  key TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS saved_items (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sync_queue (
  id TEXT PRIMARY KEY NOT NULL,
  uid TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
`;

// ── In-memory / Web IndexedDB fallback (NEVER stores API secrets!) ──────────
const memConversations = new Map<string, ConversationThread & { uid: string; deleted?: boolean }>();
const memMessages = new Map<string, ChatMessage & { uid: string; threadId: string; createdAtMs: number; deleted?: boolean }>();
const memSettings = new Map<string, { uid: string; valueJson: string; updatedAtMs: number }>();
const memSavedItems = new Map<string, SavedItemRecord>();
const memSyncQueue = new Map<string, SyncQueueItem>();

let sqliteConn: SQLiteDBConnection | null = null;
let initPromise: Promise<"capacitor_sqlite" | "indexeddb_web" | "memory"> | null = null;
let activeBackend: "capacitor_sqlite" | "indexeddb_web" | "memory" = "memory";

function openWebFallbackIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("kv")) {
          db.createObjectStore("kv", { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbPut(key: string, value: unknown): Promise<void> {
  const db = await openWebFallbackIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put({ key, value });
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openWebFallbackIdb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbGetAllPrefix<T>(prefix: string): Promise<T[]> {
  const db = await openWebFallbackIdb();
  if (!db) return [];
  return new Promise<T[]>((resolve) => {
    try {
      const tx = db.transaction("kv", "readonly");
      const req = tx.objectStore("kv").getAll();
      req.onsuccess = () => {
        const rows = (req.result || []) as Array<{ key: string; value: T }>;
        resolve(rows.filter((r) => r.key.startsWith(prefix)).map((r) => r.value));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function initDurableLocalStore(): Promise<
  "capacitor_sqlite" | "indexeddb_web" | "memory"
> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (Capacitor.isNativePlatform()) {
      try {
        const sqlite = new SQLiteConnection(CapacitorSQLite);
        const conn = await sqlite.createConnection(
          DB_NAME,
          false,
          "no-encryption",
          DB_VERSION,
          false
        );
        await conn.open();
        await conn.execute(SCHEMA_SQL);
        sqliteConn = conn;
        activeBackend = "capacitor_sqlite";
        return activeBackend;
      } catch (err) {
        console.warn("Capacitor SQLite unavailable; falling back to IndexedDB:", err);
      }
    }

    const testDb = await openWebFallbackIdb();
    activeBackend = testDb ? "indexeddb_web" : "memory";
    return activeBackend;
  })();
  return initPromise;
}

export function getActiveStorageBackend():
  | "capacitor_sqlite"
  | "indexeddb_web"
  | "memory" {
  return activeBackend;
}

export async function upsertLocalConversation(
  uid: string,
  thread: ConversationThread
): Promise<void> {
  await initDurableLocalStore();
  const now = Date.now();
  if (sqliteConn) {
    await sqliteConn.run(
      `INSERT INTO conversations (id, uid, title, created_at_ms, updated_at_ms, deleted)
       VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET title=excluded.title, updated_at_ms=excluded.updated_at_ms, deleted=0`,
      [thread.id, uid, thread.title.slice(0, 120), thread.updatedAtMs || now, thread.updatedAtMs || now]
    );
    return;
  }
  const rec = { ...thread, uid, deleted: false };
  memConversations.set(thread.id, rec);
  await idbPut(`conv:${uid}:${thread.id}`, rec);
}

export async function listLocalConversations(
  uid: string
): Promise<ConversationThread[]> {
  await initDurableLocalStore();
  if (sqliteConn) {
    const res = await sqliteConn.query(
      `SELECT id, title, updated_at_ms FROM conversations
       WHERE uid = ? AND deleted = 0 ORDER BY updated_at_ms DESC LIMIT 250`,
      [uid]
    );
    return (res.values || []).map((row) => ({
      id: String(row.id),
      title: String(row.title),
      updatedAtMs: Number(row.updated_at_ms) || Date.now(),
    }));
  }

  const fromIdb = await idbGetAllPrefix<ConversationThread & { uid: string; deleted?: boolean }>(
    `conv:${uid}:`
  );
  const byId = new Map<string, ConversationThread & { uid: string; deleted?: boolean }>();
  for (const r of fromIdb) {
    if (!r.deleted) byId.set(r.id, r);
  }
  for (const r of memConversations.values()) {
    if (r.uid === uid && !r.deleted) byId.set(r.id, r);
    else if (r.uid === uid && r.deleted) byId.delete(r.id);
  }
  return Array.from(byId.values())
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
    .map(({ id, title, updatedAtMs }) => ({ id, title, updatedAtMs }));
}

export async function deleteLocalConversation(
  uid: string,
  threadId: string
): Promise<void> {
  await initDurableLocalStore();
  if (sqliteConn) {
    await sqliteConn.run(
      `UPDATE conversations SET deleted = 1, updated_at_ms = ? WHERE id = ? AND uid = ?`,
      [Date.now(), threadId, uid]
    );
    await sqliteConn.run(
      `UPDATE messages SET deleted = 1 WHERE thread_id = ? AND uid = ?`,
      [threadId, uid]
    );
    return;
  }
  const existing = memConversations.get(threadId);
  if (existing) memConversations.set(threadId, { ...existing, deleted: true });
  await idbDelete(`conv:${uid}:${threadId}`);
}

function isPlainMetaObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2_048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function sanitizeLoadedAgentMeta(
  raw: unknown
): ChatMessage["agentMeta"] | undefined {
  if (!isPlainMetaObject(raw)) return undefined;
  if (raw.schemaVersion !== 1) return undefined;
  if (typeof raw.agentId !== "string" || !raw.agentId.trim()) return undefined;
  if (typeof raw.kind !== "string" || typeof raw.status !== "string") return undefined;
  if (typeof raw.ok !== "boolean") return undefined;
  if (typeof raw.summaryText !== "string") return undefined;
  if (typeof raw.untrustedExternalContent !== "boolean") return undefined;
  if (typeof raw.latencyMs !== "number" || !Number.isFinite(raw.latencyMs)) return undefined;
  if (typeof raw.recordedAtMs !== "number" || !Number.isFinite(raw.recordedAtMs)) return undefined;

  let safeSources: NonNullable<ChatMessage["agentMeta"]>["sources"] | undefined;
  if (Array.isArray(raw.sources)) {
    const filtered = raw.sources
      .filter((item): item is Record<string, unknown> => isPlainMetaObject(item))
      .map((item) => {
        if (!isSafeHttpsUrl(item.url)) return null;
        if (typeof item.title !== "string" || typeof item.source !== "string") return null;
        return {
          title: item.title,
          url: item.url,
          snippet: typeof item.snippet === "string" ? item.snippet : "",
          source: item.source,
          ...(typeof item.publishedAt === "string" ? { publishedAt: item.publishedAt } : {}),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .slice(0, 12);
    if (filtered.length > 0) safeSources = filtered;
  }

  let safeAttribution: NonNullable<ChatMessage["agentMeta"]>["attribution"] | undefined;
  if (isPlainMetaObject(raw.attribution) && typeof raw.attribution.text === "string") {
    safeAttribution = {
      text: raw.attribution.text,
      ...(isSafeHttpsUrl(raw.attribution.url) ? { url: raw.attribution.url } : {}),
    };
  }

  let safeError: NonNullable<ChatMessage["agentMeta"]>["error"] | undefined;
  if (
    isPlainMetaObject(raw.error) &&
    typeof raw.error.code === "string" &&
    typeof raw.error.userMessage === "string" &&
    typeof raw.error.retryable === "boolean"
  ) {
    safeError = {
      code: raw.error.code as NonNullable<ChatMessage["agentMeta"]>["error"] extends { code: infer C } ? C : never,
      userMessage: raw.error.userMessage,
      retryable: raw.error.retryable,
      ...(typeof raw.error.statusCode === "number" && Number.isFinite(raw.error.statusCode)
        ? { statusCode: raw.error.statusCode }
        : {}),
    };
  }

  return {
    schemaVersion: 1,
    ...(typeof raw.requestId === "string" ? { requestId: raw.requestId } : {}),
    agentId: raw.agentId,
    kind: raw.kind as NonNullable<ChatMessage["agentMeta"]>["kind"],
    status: raw.status as NonNullable<ChatMessage["agentMeta"]>["status"],
    ok: raw.ok,
    summaryText: raw.summaryText,
    data: isPlainMetaObject(raw.data) ? raw.data : null,
    ...(safeSources ? { sources: safeSources } : {}),
    ...(safeAttribution ? { attribution: safeAttribution } : {}),
    untrustedExternalContent: raw.untrustedExternalContent,
    latencyMs: raw.latencyMs,
    ...(safeError ? { error: safeError } : {}),
    recordedAtMs: raw.recordedAtMs,
  };
}

export async function upsertLocalMessage(
  uid: string,
  threadId: string,
  message: ChatMessage,
  createdAtMs = Date.now()
): Promise<void> {
  await initDurableLocalStore();
  const safeAgentMeta = message.agentMeta
    ? sanitizeLoadedAgentMeta(message.agentMeta)
    : undefined;
  const metaJson = JSON.stringify({
    neuralMeta: message.neuralMeta,
    error: message.error,
    ...(safeAgentMeta ? { agentMeta: safeAgentMeta } : {}),
  });
  if (sqliteConn) {
    await sqliteConn.run(
      `INSERT INTO messages (id, uid, thread_id, role, content, timestamp_label, meta_json, created_at_ms, deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET content=excluded.content, meta_json=excluded.meta_json, deleted=0`,
      [
        message.id,
        uid,
        threadId,
        message.role,
        message.content,
        message.timestamp,
        metaJson,
        createdAtMs,
      ]
    );
    return;
  }
  const rec = {
    ...message,
    ...(safeAgentMeta ? { agentMeta: safeAgentMeta } : { agentMeta: undefined }),
    uid,
    threadId,
    createdAtMs,
    deleted: false,
  };
  memMessages.set(message.id, rec);
  await idbPut(`msg:${uid}:${threadId}:${message.id}`, rec);
}

export async function listLocalMessages(
  uid: string,
  threadId: string
): Promise<ChatMessage[]> {
  await initDurableLocalStore();
  if (sqliteConn) {
    const res = await sqliteConn.query(
      `SELECT id, role, content, timestamp_label, meta_json FROM messages
       WHERE uid = ? AND thread_id = ? AND deleted = 0 ORDER BY created_at_ms ASC LIMIT 400`,
      [uid, threadId]
    );
    return (res.values || []).map((row) => {
      let meta: {
        neuralMeta?: ChatMessage["neuralMeta"];
        error?: boolean;
        agentMeta?: unknown;
      } = {};
      try {
        if (row.meta_json) meta = JSON.parse(String(row.meta_json));
      } catch {
        // ignore bad meta JSON
      }
      const agentMeta = sanitizeLoadedAgentMeta(meta.agentMeta);
      return {
        id: String(row.id),
        role: row.role === "assistant" ? "assistant" : "user",
        content: String(row.content),
        timestamp: String(row.timestamp_label),
        neuralMeta: meta.neuralMeta,
        error: meta.error,
        ...(agentMeta ? { agentMeta } : {}),
      };
    });
  }

  const fromIdb = await idbGetAllPrefix<
    ChatMessage & { uid: string; threadId: string; createdAtMs: number; deleted?: boolean }
  >(`msg:${uid}:${threadId}:`);
  const byId = new Map<
    string,
    ChatMessage & { uid: string; threadId: string; createdAtMs: number; deleted?: boolean }
  >();
  for (const r of fromIdb) {
    if (!r.deleted) byId.set(r.id, r);
  }
  for (const r of memMessages.values()) {
    if (r.uid === uid && r.threadId === threadId && !r.deleted) {
      byId.set(r.id, r);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => a.createdAtMs - b.createdAtMs)
    .map(({ id, role, content, timestamp, neuralMeta, error, agentMeta }) => {
      const safeAgentMeta = sanitizeLoadedAgentMeta(agentMeta);
      return {
        id,
        role,
        content,
        timestamp,
        neuralMeta,
        error,
        ...(safeAgentMeta ? { agentMeta: safeAgentMeta } : {}),
      };
    });
}

export async function saveKvSetting(
  uid: string,
  settingKey: string,
  value: unknown
): Promise<void> {
  await initDurableLocalStore();
  const key = `${uid}:${settingKey}`;
  const valueJson = JSON.stringify(value);
  const now = Date.now();
  if (sqliteConn) {
    await sqliteConn.run(
      `INSERT INTO kv_settings (key, uid, value_json, updated_at_ms)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at_ms=excluded.updated_at_ms`,
      [key, uid, valueJson, now]
    );
    return;
  }
  memSettings.set(key, { uid, valueJson, updatedAtMs: now });
  await idbPut(`kv:${key}`, { uid, valueJson, updatedAtMs: now });
}

export async function loadKvSetting<T>(
  uid: string,
  settingKey: string,
  fallback: T
): Promise<T> {
  await initDurableLocalStore();
  const key = `${uid}:${settingKey}`;
  if (sqliteConn) {
    const res = await sqliteConn.query(
      `SELECT value_json FROM kv_settings WHERE key = ? LIMIT 1`,
      [key]
    );
    const raw = res.values?.[0]?.value_json;
    if (raw) {
      try {
        return JSON.parse(String(raw)) as T;
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
  const mem = memSettings.get(key);
  if (mem) {
    try {
      return JSON.parse(mem.valueJson) as T;
    } catch {
      return fallback;
    }
  }
  const rows = await idbGetAllPrefix<{ uid: string; valueJson: string }>(`kv:${key}`);
  if (rows[0]) {
    try {
      return JSON.parse(rows[0].valueJson) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

export async function enqueueSyncOperation(item: Omit<SyncQueueItem, "id" | "createdAtMs" | "attempts">): Promise<void> {
  await initDurableLocalStore();
  const rec: SyncQueueItem = {
    ...item,
    id: `sq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAtMs: Date.now(),
    attempts: 0,
  };
  if (sqliteConn) {
    await sqliteConn.run(
      `INSERT INTO sync_queue (id, uid, entity_type, entity_id, operation, payload_json, created_at_ms, attempts)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
      [rec.id, rec.uid, rec.entityType, rec.entityId, rec.operation, rec.payloadJson, rec.createdAtMs]
    );
    return;
  }
  memSyncQueue.set(rec.id, rec);
  await idbPut(`sq:${rec.uid}:${rec.id}`, rec);
}

export async function listPendingSyncOperations(uid: string): Promise<SyncQueueItem[]> {
  await initDurableLocalStore();
  if (sqliteConn) {
    const res = await sqliteConn.query(
      `SELECT * FROM sync_queue WHERE uid = ? ORDER BY created_at_ms ASC LIMIT 100`,
      [uid]
    );
    return (res.values || []).map((row) => ({
      id: String(row.id),
      uid: String(row.uid),
      entityType: row.entity_type as SyncQueueItem["entityType"],
      entityId: String(row.entity_id),
      operation: row.operation as SyncQueueItem["operation"],
      payloadJson: String(row.payload_json),
      createdAtMs: Number(row.created_at_ms),
      attempts: Number(row.attempts) || 0,
    }));
  }
  const rows = await idbGetAllPrefix<SyncQueueItem>(`sq:${uid}:`);
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const r of memSyncQueue.values()) {
    if (r.uid === uid) byId.set(r.id, r);
  }
  return Array.from(byId.values()).sort((a, b) => a.createdAtMs - b.createdAtMs);
}

export async function removeSyncOperation(uid: string, queueId: string): Promise<void> {
  await initDurableLocalStore();
  if (sqliteConn) {
    await sqliteConn.run(`DELETE FROM sync_queue WHERE id = ? AND uid = ?`, [queueId, uid]);
    return;
  }
  memSyncQueue.delete(queueId);
  await idbDelete(`sq:${uid}:${queueId}`);
}

export async function getDurableStorageStats(uid: string): Promise<DurableStorageStats> {
  await initDurableLocalStore();
  const convs = await listLocalConversations(uid);
  const queue = await listPendingSyncOperations(uid);
  let messagesCount = 0;
  let estimatedBytes = JSON.stringify(convs).length;

  for (const c of convs.slice(0, 50)) {
    const msgs = await listLocalMessages(uid, c.id);
    messagesCount += msgs.length;
    estimatedBytes += JSON.stringify(msgs).length;
  }

  let savedItemsCount = 0;
  for (const item of memSavedItems.values()) {
    if (item.uid === uid && !item.deleted) savedItemsCount += 1;
  }

  return {
    backend: activeBackend,
    threadsCount: convs.length,
    messagesCount,
    savedItemsCount,
    pendingSyncCount: queue.length,
    estimatedBytes,
  };
}

export async function clearAllDurableLocalData(uid: string): Promise<void> {
  await initDurableLocalStore();
  if (sqliteConn) {
    await sqliteConn.run(`DELETE FROM messages WHERE uid = ?`, [uid]);
    await sqliteConn.run(`DELETE FROM conversations WHERE uid = ?`, [uid]);
    await sqliteConn.run(`DELETE FROM saved_items WHERE uid = ?`, [uid]);
    await sqliteConn.run(`DELETE FROM sync_queue WHERE uid = ?`, [uid]);
    await sqliteConn.run(`DELETE FROM kv_settings WHERE uid = ?`, [uid]);
    return;
  }
  for (const [k, v] of memConversations.entries()) {
    if (v.uid === uid) {
      memConversations.delete(k);
      await idbDelete(`conv:${uid}:${k}`);
    }
  }
  for (const [k, v] of memMessages.entries()) {
    if (v.uid === uid) {
      memMessages.delete(k);
      await idbDelete(`msg:${uid}:${v.threadId}:${k}`);
    }
  }
  for (const [k, v] of memSyncQueue.entries()) {
    if (v.uid === uid) {
      memSyncQueue.delete(k);
      await idbDelete(`sq:${uid}:${k}`);
    }
  }
}
