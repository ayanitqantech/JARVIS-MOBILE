/**
 * Cloudflare Worker SQLite-backed Durable Object for strongly consistent,
 * distributed cross-edge quota reservation, search quota enforcement,
 * provider API consumption tracking, and rate-limiting.
 *
 * Free-tier compatibility:
 * Cloudflare Workers Free includes SQLite-backed Durable Objects (100 classes,
 * 5 GB total SQLite storage, 100,000 requests/day, 13,000 GB-seconds/day).
 * Provides single-writer atomic transactions per user without Workers Paid.
 *
 * Note: Binding is intentionally optional so the Worker degrades cleanly to
 * isolate-local tracking when `QUOTA_LEDGER_DO` is not yet bound in wrangler.toml.
 */

import { getWorkerUtcBucket } from "./quotaTracker";

export interface SqlStorageCursorLike {
  toArray(): Array<Record<string, unknown>>;
}

export interface SqlStorageLike {
  exec(query: string, ...bindings: unknown[]): SqlStorageCursorLike;
}

export interface DurableObjectStorageLike {
  sql: SqlStorageLike;
}

export interface DurableObjectStateLike {
  storage: DurableObjectStorageLike;
}

export interface DurableObjectStubLike {
  fetch(input: string | Request, init?: RequestInit): Promise<Response>;
}

export interface DurableObjectNamespaceLike {
  idFromName(name: string): unknown;
  get(id: unknown): DurableObjectStubLike;
}

const STALE_RESERVATION_TTL_MS = 5 * 60 * 1000;

export class QuotaLedgerDurableObject {
  private readonly sql: SqlStorageLike;
  private initialized = false;

  constructor(state: DurableObjectStateLike) {
    this.sql = state.storage.sql;
  }

  private ensureSchema(): void {
    if (this.initialized) return;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS quota_buckets (
        scope TEXT NOT NULL,
        bucket_key TEXT NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (scope, bucket_key)
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS quota_inflight (
        reservation_id TEXT PRIMARY KEY,
        date_key TEXT NOT NULL,
        month_key TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS search_quota_buckets (
        scope TEXT NOT NULL,
        bucket_key TEXT NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (scope, bucket_key)
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS search_quota_inflight (
        reservation_id TEXT PRIMARY KEY,
        date_key TEXT NOT NULL,
        month_key TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS search_provider_usage (
        bucket_date TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        calls INTEGER NOT NULL DEFAULT 0,
        successes INTEGER NOT NULL DEFAULT 0,
        failures INTEGER NOT NULL DEFAULT 0,
        credits_est INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bucket_date, provider_id)
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS rate_hits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        route_key TEXT NOT NULL,
        ts_ms INTEGER NOT NULL
      )
    `);
    this.initialized = true;
  }

  private readUsedFrom(
    table: "quota_buckets" | "search_quota_buckets",
    scope: "daily" | "monthly",
    bucketKey: string
  ): number {
    const rows = this.sql
      .exec(
        `SELECT used_count FROM ${table} WHERE scope = ? AND bucket_key = ?`,
        scope,
        bucketKey
      )
      .toArray();
    return Number(rows[0]?.used_count ?? 0);
  }

  private incrementUsedIn(
    table: "quota_buckets" | "search_quota_buckets",
    scope: "daily" | "monthly",
    bucketKey: string,
    delta: number
  ): void {
    this.sql.exec(
      `INSERT INTO ${table} (scope, bucket_key, used_count)
       VALUES (?, ?, ?)
       ON CONFLICT(scope, bucket_key)
       DO UPDATE SET used_count = used_count + excluded.used_count`,
      scope,
      bucketKey,
      delta
    );
  }

  private pruneStale(
    table: "quota_inflight" | "search_quota_inflight",
    nowMs: number
  ): void {
    const cutoff = nowMs - STALE_RESERVATION_TTL_MS;
    this.sql.exec(`DELETE FROM ${table} WHERE created_at_ms < ?`, cutoff);
  }

  private handleReserveFor(
    bucketTable: "quota_buckets" | "search_quota_buckets",
    inflightTable: "quota_inflight" | "search_quota_inflight",
    body: {
      reservationId?: unknown;
      dailyLimit?: unknown;
      monthlyLimit?: unknown;
      nowMs?: unknown;
    }
  ): Response {
    const nowMs =
      typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    const dailyLimit =
      typeof body.dailyLimit === "number" && Number.isFinite(body.dailyLimit)
        ? Math.max(0, Math.floor(body.dailyLimit))
        : 0;
    const monthlyLimit =
      typeof body.monthlyLimit === "number" && Number.isFinite(body.monthlyLimit)
        ? Math.max(0, Math.floor(body.monthlyLimit))
        : 0;
    const reservationId =
      typeof body.reservationId === "string" && body.reservationId.trim()
        ? body.reservationId.trim().slice(0, 128)
        : `res_${crypto.randomUUID()}`;

    this.pruneStale(inflightTable, nowMs);
    const bucket = getWorkerUtcBucket(nowMs);

    const dailyUsed = this.readUsedFrom(bucketTable, "daily", bucket.dateKey);
    const monthlyUsed = this.readUsedFrom(bucketTable, "monthly", bucket.monthKey);

    const activeDaily = Number(
      this.sql
        .exec(`SELECT COUNT(*) AS cnt FROM ${inflightTable} WHERE date_key = ?`, bucket.dateKey)
        .toArray()[0]?.cnt ?? 0
    );
    const activeMonthly = Number(
      this.sql
        .exec(`SELECT COUNT(*) AS cnt FROM ${inflightTable} WHERE month_key = ?`, bucket.monthKey)
        .toArray()[0]?.cnt ?? 0
    );

    if (dailyUsed + activeDaily >= dailyLimit) {
      return Response.json(
        {
          ok: false,
          scope: "daily",
          limit: dailyLimit,
          dailyLimit,
          dailyUsed,
          monthlyLimit,
          monthlyUsed,
          resetAt: bucket.dailyResetAt,
        },
        { status: 429 }
      );
    }
    if (monthlyUsed + activeMonthly >= monthlyLimit) {
      return Response.json(
        {
          ok: false,
          scope: "monthly",
          limit: monthlyLimit,
          dailyLimit,
          dailyUsed,
          monthlyLimit,
          monthlyUsed,
          resetAt: bucket.monthlyResetAt,
        },
        { status: 429 }
      );
    }

    this.sql.exec(
      `INSERT OR REPLACE INTO ${inflightTable} (reservation_id, date_key, month_key, created_at_ms) VALUES (?, ?, ?, ?)`,
      reservationId,
      bucket.dateKey,
      bucket.monthKey,
      nowMs
    );

    return Response.json({
      ok: true,
      reservationId,
      dailyUsed,
      monthlyUsed,
      remainingDaily: Math.max(0, dailyLimit - (dailyUsed + activeDaily + 1)),
      remainingMonthly: Math.max(0, monthlyLimit - (monthlyUsed + activeMonthly + 1)),
      resetAt: bucket.dailyResetAt,
      monthlyResetAt: bucket.monthlyResetAt,
    });
  }

  private handleCommitFor(
    bucketTable: "quota_buckets" | "search_quota_buckets",
    inflightTable: "quota_inflight" | "search_quota_inflight",
    body: { reservationId?: unknown }
  ): Response {
    const reservationId =
      typeof body.reservationId === "string" ? body.reservationId.trim() : "";
    if (!reservationId) {
      return Response.json({ ok: false, error: "reservationId required" }, { status: 400 });
    }
    const row = this.sql
      .exec(`SELECT date_key, month_key FROM ${inflightTable} WHERE reservation_id = ?`, reservationId)
      .toArray()[0];
    if (!row) {
      return Response.json({ ok: false, settled: false });
    }
    // Always charge the reservation's original UTC bucket to prevent midnight rollover skew.
    const dateKey = String(row.date_key);
    const monthKey = String(row.month_key);
    this.sql.exec(`DELETE FROM ${inflightTable} WHERE reservation_id = ?`, reservationId);
    this.incrementUsedIn(bucketTable, "daily", dateKey, 1);
    this.incrementUsedIn(bucketTable, "monthly", monthKey, 1);
    return Response.json({ ok: true, settled: true, dateKey, monthKey });
  }

  private handleReleaseFor(
    inflightTable: "quota_inflight" | "search_quota_inflight",
    body: { reservationId?: unknown }
  ): Response {
    const reservationId =
      typeof body.reservationId === "string" ? body.reservationId.trim() : "";
    if (!reservationId) {
      return Response.json({ ok: false, error: "reservationId required" }, { status: 400 });
    }
    const row = this.sql
      .exec(`SELECT reservation_id FROM ${inflightTable} WHERE reservation_id = ?`, reservationId)
      .toArray()[0];
    if (!row) {
      return Response.json({ ok: false, released: false });
    }
    this.sql.exec(`DELETE FROM ${inflightTable} WHERE reservation_id = ?`, reservationId);
    return Response.json({ ok: true, released: true });
  }

  private handleSearchUsage(body: { nowMs?: unknown }): Response {
    const nowMs =
      typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    this.pruneStale("search_quota_inflight", nowMs);
    const bucket = getWorkerUtcBucket(nowMs);
    const dailyUsed = this.readUsedFrom("search_quota_buckets", "daily", bucket.dateKey);
    const monthlyUsed = this.readUsedFrom("search_quota_buckets", "monthly", bucket.monthKey);
    const providerRows = this.sql
      .exec(
        "SELECT provider_id, calls, successes, failures, credits_est FROM search_provider_usage WHERE bucket_date = ?",
        bucket.dateKey
      )
      .toArray();
    return Response.json({
      ok: true,
      dateKey: bucket.dateKey,
      monthKey: bucket.monthKey,
      dailyUsed,
      monthlyUsed,
      dailyResetAt: bucket.dailyResetAt,
      monthlyResetAt: bucket.monthlyResetAt,
      providerUsage: providerRows.map((r) => ({
        providerId: String(r.provider_id),
        calls: Number(r.calls ?? 0),
        successes: Number(r.successes ?? 0),
        failures: Number(r.failures ?? 0),
        creditsEst: Number(r.credits_est ?? 0),
      })),
    });
  }

  private handleRecordSearchProviderUsage(body: {
    providerId?: unknown;
    ok?: unknown;
    creditsEst?: unknown;
    nowMs?: unknown;
  }): Response {
    const providerId =
      typeof body.providerId === "string" ? body.providerId.trim().slice(0, 40) : "";
    if (!providerId || !/^[a-z0-9_-]+$/i.test(providerId)) {
      return Response.json({ ok: false, error: "Invalid providerId" }, { status: 400 });
    }
    const nowMs =
      typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    const bucket = getWorkerUtcBucket(nowMs);
    const ok = body.ok === true;
    const credits =
      typeof body.creditsEst === "number" && Number.isFinite(body.creditsEst)
        ? Math.max(0, Math.floor(body.creditsEst))
        : 0;

    this.sql.exec(
      `INSERT INTO search_provider_usage (bucket_date, provider_id, calls, successes, failures, credits_est)
       VALUES (?, ?, 1, ?, ?, ?)
       ON CONFLICT(bucket_date, provider_id)
       DO UPDATE SET
         calls = calls + 1,
         successes = successes + excluded.successes,
         failures = failures + excluded.failures,
         credits_est = credits_est + excluded.credits_est`,
      bucket.dateKey,
      providerId,
      ok ? 1 : 0,
      ok ? 0 : 1,
      credits
    );
    return Response.json({ ok: true });
  }

  private handleRateCheck(body: {
    routeKey?: unknown;
    limit?: unknown;
    windowMs?: unknown;
    nowMs?: unknown;
  }): Response {
    const routeKey =
      typeof body.routeKey === "string" && body.routeKey.trim()
        ? body.routeKey.trim().slice(0, 64)
        : "default";
    const limit =
      typeof body.limit === "number" && Number.isFinite(body.limit)
        ? Math.max(1, Math.floor(body.limit))
        : 60;
    const windowMs =
      typeof body.windowMs === "number" && Number.isFinite(body.windowMs)
        ? Math.max(1000, Math.floor(body.windowMs))
        : 60_000;
    const nowMs =
      typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    const cutoff = nowMs - windowMs;

    this.sql.exec("DELETE FROM rate_hits WHERE ts_ms <= ?", cutoff);
    const countRows = this.sql
      .exec(
        "SELECT COUNT(*) AS cnt, MIN(ts_ms) AS oldest_ts FROM rate_hits WHERE route_key = ? AND ts_ms > ?",
        routeKey,
        cutoff
      )
      .toArray();
    const count = Number(countRows[0]?.cnt ?? 0);
    if (count >= limit) {
      const oldest = Number(countRows[0]?.oldest_ts ?? nowMs);
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      return Response.json({ allowed: false, retryAfterSeconds }, { status: 429 });
    }

    this.sql.exec("INSERT INTO rate_hits (route_key, ts_ms) VALUES (?, ?)", routeKey, nowMs);
    return Response.json({ allowed: true, retryAfterSeconds: 0 });
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    if (request.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    switch (url.pathname) {
      case "/reserve":
        return this.handleReserveFor("quota_buckets", "quota_inflight", body);
      case "/commit":
        return this.handleCommitFor("quota_buckets", "quota_inflight", body);
      case "/release":
        return this.handleReleaseFor("quota_inflight", body);
      case "/search-reserve":
        return this.handleReserveFor("search_quota_buckets", "search_quota_inflight", body);
      case "/search-commit":
        return this.handleCommitFor("search_quota_buckets", "search_quota_inflight", body);
      case "/search-release":
        return this.handleReleaseFor("search_quota_inflight", body);
      case "/search-usage":
        return this.handleSearchUsage(body);
      case "/search-provider-usage":
        return this.handleRecordSearchProviderUsage(body);
      case "/rate-check":
        return this.handleRateCheck(body);
      default:
        return Response.json({ error: "Not found" }, { status: 404 });
    }
  }
}
