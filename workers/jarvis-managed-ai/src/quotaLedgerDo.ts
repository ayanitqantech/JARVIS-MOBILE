/**
 * Cloudflare Worker SQLite-backed Durable Object for strongly consistent,
 * distributed cross-edge quota reservation and rate-limiting.
 *
 * Free-tier compatibility:
 * Cloudflare Workers Free includes SQLite-backed Durable Objects (100 classes,
 * 5 GB total SQLite storage, 100,000 requests/day, 13,000 GB-seconds/day).
 * This provides single-writer atomic transactions per user without paying for
 * Workers Paid or hitting Workers KV's 1,000 writes/day eventual-consistency cap.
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
  transactionSync?<T>(callback: () => T): T;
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
const SETTLED_RETENTION_MS = 24 * 60 * 60 * 1000;

export class QuotaLedgerDurableObject {
  private readonly storage: DurableObjectStorageLike;
  private readonly sql: SqlStorageLike;
  private initialized = false;

  constructor(state: DurableObjectStateLike) {
    this.storage = state.storage;
    this.sql = state.storage.sql;
  }

  private runInTransaction<T>(callback: () => T): T {
    if (typeof this.storage.transactionSync === "function") {
      return this.storage.transactionSync(callback);
    }
    return callback();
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
      CREATE TABLE IF NOT EXISTS quota_settled (
        reservation_id TEXT PRIMARY KEY,
        outcome TEXT NOT NULL,
        date_key TEXT NOT NULL,
        month_key TEXT NOT NULL,
        settled_at_ms INTEGER NOT NULL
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

  private readSettled(
    reservationId: string
  ): { outcome: string; date_key: string; month_key: string } | null {
    const rows = this.sql
      .exec(
        "SELECT outcome, date_key, month_key FROM quota_settled WHERE reservation_id = ?",
        reservationId
      )
      .toArray();
    if (!rows[0]) return null;
    return {
      outcome: String(rows[0].outcome),
      date_key: String(rows[0].date_key),
      month_key: String(rows[0].month_key),
    };
  }

  private recordSettled(
    reservationId: string,
    outcome: "committed" | "released" | "reconciled_stale",
    dateKey: string,
    monthKey: string,
    nowMs: number
  ): void {
    this.sql.exec(
      "INSERT INTO quota_settled (reservation_id, outcome, date_key, month_key, settled_at_ms) VALUES (?, ?, ?, ?, ?)",
      reservationId,
      outcome,
      dateKey,
      monthKey,
      nowMs
    );
  }

  private readUsed(scope: "daily" | "monthly", bucketKey: string): number {
    const rows = this.sql
      .exec(
        "SELECT used_count FROM quota_buckets WHERE scope = ? AND bucket_key = ?",
        scope,
        bucketKey
      )
      .toArray();
    return Number(rows[0]?.used_count ?? 0);
  }

  private incrementUsed(scope: "daily" | "monthly", bucketKey: string, delta: number): void {
    this.sql.exec(
      `INSERT INTO quota_buckets (scope, bucket_key, used_count)
       VALUES (?, ?, ?)
       ON CONFLICT(scope, bucket_key)
       DO UPDATE SET used_count = used_count + excluded.used_count`,
      scope,
      bucketKey,
      delta
    );
  }

  /**
   * Reconciles expired in-flight reservations by charging their original UTC
   * bucket and recording `reconciled_stale` in `quota_settled` instead of
   * silently dropping potentially billable upstream usage. Late `/commit`
   * retries recognize the settled entry and return 200 without double-charging.
   */
  private reconcileStaleReservations(nowMs: number): number {
    const cutoff = nowMs - STALE_RESERVATION_TTL_MS;
    const staleRows = this.sql
      .exec(
        "DELETE FROM quota_inflight WHERE created_at_ms < ? RETURNING reservation_id, date_key, month_key",
        cutoff
      )
      .toArray();
    for (const row of staleRows) {
      const reservationId = String(row.reservation_id);
      const dateKey = String(row.date_key);
      const monthKey = String(row.month_key);
      if (this.readSettled(reservationId)) continue;
      this.incrementUsed("daily", dateKey, 1);
      this.incrementUsed("monthly", monthKey, 1);
      this.recordSettled(reservationId, "reconciled_stale", dateKey, monthKey, nowMs);
    }
    const settledCutoff = nowMs - SETTLED_RETENTION_MS;
    this.sql.exec("DELETE FROM quota_settled WHERE settled_at_ms < ?", settledCutoff);
    return staleRows.length;
  }

  private handleReserve(body: {
    reservationId?: unknown;
    dailyLimit?: unknown;
    monthlyLimit?: unknown;
    nowMs?: unknown;
  }): Response {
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

    return this.runInTransaction(() => {
      this.reconcileStaleReservations(nowMs);
      const bucket = getWorkerUtcBucket(nowMs);
      const existing = this.sql
        .exec("SELECT reservation_id FROM quota_inflight WHERE reservation_id = ?", reservationId)
        .toArray();
      if (existing.length > 0 || this.readSettled(reservationId)) {
        return Response.json(
          { ok: false, error: "reservation_id_conflict" },
          { status: 409 }
        );
      }

      const dailyUsed = this.readUsed("daily", bucket.dateKey);
      const monthlyUsed = this.readUsed("monthly", bucket.monthKey);

      const activeDailyRows = this.sql
        .exec(
          "SELECT COUNT(*) AS cnt FROM quota_inflight WHERE date_key = ?",
          bucket.dateKey
        )
        .toArray();
      const activeMonthlyRows = this.sql
        .exec(
          "SELECT COUNT(*) AS cnt FROM quota_inflight WHERE month_key = ?",
          bucket.monthKey
        )
        .toArray();

      const activeDaily = Number(activeDailyRows[0]?.cnt ?? 0);
      const activeMonthly = Number(activeMonthlyRows[0]?.cnt ?? 0);

      if (dailyUsed + activeDaily >= dailyLimit) {
        return Response.json(
          {
            ok: false,
            scope: "daily",
            limit: dailyLimit,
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
            resetAt: bucket.monthlyResetAt,
          },
          { status: 429 }
        );
      }

      // Never replace an existing reservation: the preflight collision check and
      // primary key preserve its existing accounting slot.
      this.sql.exec(
        "INSERT INTO quota_inflight (reservation_id, date_key, month_key, created_at_ms) VALUES (?, ?, ?, ?)",
        reservationId,
        bucket.dateKey,
        bucket.monthKey,
        nowMs
      );

      return Response.json({
        ok: true,
        reservationId,
        remainingDaily: Math.max(0, dailyLimit - (dailyUsed + activeDaily + 1)),
        resetAt: bucket.dailyResetAt,
      });
    });
  }

  private handleCommit(body: { reservationId?: unknown; nowMs?: unknown }): Response {
    const reservationId =
      typeof body.reservationId === "string" ? body.reservationId.trim() : "";
    if (!reservationId) {
      return Response.json({ ok: false, error: "reservationId required" }, { status: 400 });
    }
    const nowMs =
      typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    // Cloudflare SQLite DOs forbid raw SQL BEGIN/COMMIT/ROLLBACK; wrap the
    // DELETE + bucket increments + settled marker in storage.transactionSync
    // so any failure rolls back all mutations atomically.
    return this.runInTransaction(() => {
      const prior = this.readSettled(reservationId);
      if (prior) {
        if (prior.outcome === "released") {
          return Response.json(
            { ok: false, settled: false, error: "reservation_already_released" },
            { status: 409 }
          );
        }
        return Response.json({
          ok: true,
          settled: true,
          duplicate: true,
          outcome: prior.outcome,
          dateKey: prior.date_key,
          monthKey: prior.month_key,
        });
      }

      const deletedRows = this.sql
        .exec(
          "DELETE FROM quota_inflight WHERE reservation_id = ? RETURNING date_key, month_key",
          reservationId
        )
        .toArray();
      const row = deletedRows[0];
      if (!row) {
        return Response.json(
          { ok: false, settled: false, error: "reservation_not_found" },
          { status: 404 }
        );
      }
      // Always charge the reservation's original UTC bucket to prevent midnight rollover skew.
      const dateKey = String(row.date_key);
      const monthKey = String(row.month_key);
      this.incrementUsed("daily", dateKey, 1);
      this.incrementUsed("monthly", monthKey, 1);
      this.recordSettled(reservationId, "committed", dateKey, monthKey, nowMs);
      return Response.json({ ok: true, settled: true, duplicate: false, outcome: "committed", dateKey, monthKey });
    });
  }

  private handleRelease(body: { reservationId?: unknown; nowMs?: unknown }): Response {
    const reservationId =
      typeof body.reservationId === "string" ? body.reservationId.trim() : "";
    if (!reservationId) {
      return Response.json({ ok: false, error: "reservationId required" }, { status: 400 });
    }
    const nowMs =
      typeof body.nowMs === "number" && Number.isFinite(body.nowMs) ? body.nowMs : Date.now();
    return this.runInTransaction(() => {
      const prior = this.readSettled(reservationId);
      if (prior) {
        if (prior.outcome === "released") {
          return Response.json({ ok: true, released: true, duplicate: true });
        }
        return Response.json(
          { ok: false, released: false, error: "reservation_already_settled" },
          { status: 409 }
        );
      }

      const deletedRows = this.sql
        .exec(
          "DELETE FROM quota_inflight WHERE reservation_id = ? RETURNING date_key, month_key",
          reservationId
        )
        .toArray();
      const row = deletedRows[0];
      if (!row) {
        return Response.json(
          { ok: false, released: false, error: "reservation_not_found" },
          { status: 404 }
        );
      }
      this.recordSettled(
        reservationId,
        "released",
        String(row.date_key),
        String(row.month_key),
        nowMs
      );
      return Response.json({ ok: true, released: true, duplicate: false });
    });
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

    return this.runInTransaction(() => {
      this.sql.exec("DELETE FROM rate_hits WHERE route_key = ? AND ts_ms <= ?", routeKey, cutoff);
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
    });
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureSchema();
    const url = new URL(request.url);
    if (request.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      switch (url.pathname) {
        case "/reserve":
          return this.handleReserve(body);
        case "/commit":
          return this.handleCommit(body);
        case "/release":
          return this.handleRelease(body);
        case "/rate-check":
          return this.handleRateCheck(body);
        default:
          return Response.json({ error: "Not found" }, { status: 404 });
      }
    } catch {
      // transactionSync already rolled back any partial SQL writes.
      return Response.json({ ok: false, error: "ledger_error" }, { status: 500 });
    }
  }
}
