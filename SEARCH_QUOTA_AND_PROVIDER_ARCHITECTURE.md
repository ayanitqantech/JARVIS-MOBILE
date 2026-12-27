# Search Quota, Plans & Multi-Provider Architecture (Phase 0)

**Date**: 2026-12-27

---

## 1. Logical Search vs. Provider API Consumption

A single user search submission counts as **ONE (1) logical user search** against the user's daily/monthly quota — even if the backend internally retries or fails over across 2–4 providers.

Provider-level API consumption is tracked **independently** per provider (`firecrawl`, `tavily`, `exa`, `wikimedia`, `duckduckgo_instant`, `custom_searxng`) inside the backend ledger (`search_provider_usage`) and client telemetry map so operators can monitor free-tier exhaustion and avoid surprise bills.

| Event | Logical User Quota Impact | Provider Usage Counter Impact |
|---|---|---|
| Fresh live search succeeds (1 provider) | +1 committed | +1 call for that provider |
| Primary fails, fallback succeeds (2 providers tried) | **+1 committed** | +1 attempt on primary, +1 success on fallback |
| All providers fail / timeout / rate-limited | **0 (reservation released / refunded)** | Attempts still recorded per provider |
| Cache hit (local SQLite or in-memory TTL) | **0** (no backend search invoked) | 0 |
| Personal BYOK search (user's own key) | **0 managed credits consumed** (account-level RPM safety limit still applies if proxied) | Tracked under local BYOK usage only |

---

## 2. Centralized Plan Architecture (Future Monetization Ready)

Plan limits are defined centrally in configuration (`src/services/knowledge/searchPlanConfig.ts` and mirrored in `workers/jarvis-managed-ai/src/platformConfig.ts`) — **no billing or payment SDKs are added**.

| Plan | Status | Daily Limit | Monthly Limit | Max Results | Allowed Providers | Priority | Features |
|---|---|---|---|---|---|---|---|
| `free` | **Active (Default)** | **10** | **200** | 5 | `firecrawl`, `wikimedia`, `duckduckgo_instant`, `custom_searxng` | Standard | Web search, encyclopedic fallback, news mode, offline cache, BYOK |
| `pro` | Defined (Inactive) | 100 | 2,000 | 8 | All above + `tavily` | Elevated | + News freshness priority, higher cache TTL |
| `premium` | Defined (Inactive) | 500 | 10,000 | 10 | All above + `exa` | High | + Multi-provider comparison, extended synthesis context |
| `custom` | Defined (Config-driven) | Configurable | Configurable | Configurable | Configurable | Configurable | Admin-assigned override via Worker env config |

**Enforcement rules**:
- Users cannot select, send, or escalate their own plan tier from the frontend.
- Backend Worker resolves plan strictly from server configuration (verified owner/admin UID can receive configured override; all other authenticated users default to `free`).
- Limits can be updated via Cloudflare Worker environment variable `SEARCH_PLANS_JSON` or `SEARCH_QUOTA_FREE_DAILY` / `SEARCH_QUOTA_FREE_MONTHLY` **without modifying source code**.

---

## 3. Hard Backend Quota Enforcement & UTC Reset Semantics

- **Endpoint**: `POST /search` and `GET /search/usage` on `jarvis-managed-ai` Cloudflare Worker.
- **Identity**: Cryptographically verified Firebase ID Token (`Authorization: Bearer <jwt>`). Requests without a valid token are rejected with `401 Unauthorized`.
- **UTC Buckets**:
  - Daily bucket key: `YYYY-MM-DD` (UTC). Resets at `00:00:00.000Z` the next day.
  - Monthly bucket key: `YYYY-MM` (UTC). Resets at `00:00:00.000Z` on the 1st of the next UTC month.
- **Atomic Concurrency Safety**:
  - `QuotaLedgerDurableObject` (Workers Free SQLite-backed Durable Object) serializes all operations per user UID with three new tables:
    - `search_quota_buckets(scope, bucket_key, used_count)`
    - `search_quota_inflight(reservation_id, date_key, month_key, created_at_ms)`
    - `search_provider_usage(bucket_date, provider_id, calls, successes, failures, credits_est)`
  - Before calling any external search provider, the Worker executes `/search-reserve`:
    - Prunes stale in-flight reservations (>5 min).
    - Checks `dailyUsed + activeDaily < dailyLimit` AND `monthlyUsed + activeMonthly < monthlyLimit`.
    - Inserts reservation row into `search_quota_inflight` synchronously inside the single-writer DO.
  - On success (at least one provider returned a valid OK response): calls `/search-commit` (charges the **original reservation's UTC bucket** to avoid midnight rollover skew).
  - On total failure/timeout/cancellation: calls `/search-release` (removes in-flight reservation; **0 logical searches charged**).
  - When `QUOTA_LEDGER_DO` binding is not enabled in `wrangler.toml`, falls back transparently to isolate-local atomic `reserveSearchQuota()` in `quotaTracker.ts` (note: resets on cold start and is not shared across global edge isolates — activating `QUOTA_LEDGER_DO` is recommended before high-traffic launch).

### Structured Quota-Exceeded Response (HTTP 429)

```json
{
  "error": "SEARCH_QUOTA_EXCEEDED",
  "dailyLimit": 10,
  "dailyUsed": 10,
  "monthlyLimit": 200,
  "monthlyUsed": 125,
  "resetAt": "2026-12-28T00:00:00.000Z"
}
```

When monthly limit is exceeded before daily limit, `resetAt` reflects the 1st of the next UTC month (`00:00:00.000Z`).

---

## 4. Anonymous / Guest User Limitation

Firebase anonymous guest accounts can be recreated by reinstalling the app or clearing browser storage, generating a new UID. JARVIS deliberately avoids invasive device fingerprinting or hardware tracking. Mitigations:
1. Per-UID sliding-window RPM rate limit (`POST /search` rate limit).
2. Optional `ALLOW_ANONYMOUS_USERS = "false"` toggle in Cloudflare Worker config to restrict managed search quota to verified signed-in accounts if abuse occurs.
3. Transparent UI note encouraging guest users to sign in to preserve their account and quota history.

---

## 5. Multi-Provider Failover & Credential Modes

Each provider supports explicit credential modes with **zero silent cross-pool fallback**:

| Mode | Credential Source | Where Used | Consumes JARVIS Managed Credits? |
|---|---|---|---|
| `keyless` | None (public endpoint) | Firecrawl keyless, Wikimedia, DuckDuckGo Instant Answer | Managed quota counts logical search on Worker `/search`; local/direct fallback clearly labeled |
| `managed` | Cloudflare Worker Secret (`FIRECRAWL_API_KEY`, `TAVILY_API_KEY`, `EXA_API_KEY`) | Inside Worker `/search` only (never sent to client) | **Yes** (1 logical search per user request) |
| `byok` | User's `SecureKeyStore` (`jarvis_searchkey_{uid}_{providerId}`) | Direct HTTPS call from device (never logged or sent to Firestore/Worker secrets) | **No** (if BYOK key fails, error is surfaced — never falls back to managed key) |

---

## 6. Persistent Cache Policy & Provider Compliance

- SQLite table `knowledge_cache` stores normalized, sanitized, URL/content-hash deduplicated results with `retrieved_at_ms`, `last_verified_at_ms`, `published_at`, `expires_at_ms`, `language`, and `is_cacheable`.
- Providers with non-caching terms (e.g., Brave Search standard tier) carry `allowPersistentCache: false` and are **excluded** from `knowledge_cache` writes.
- Default TTL policies:
  - News / current events: **15 minutes**
  - General web search: **6 hours**
  - Technical docs: **24 hours**
  - Encyclopedic / historical facts: **7 days**
- Storage cap: default **300 entries / ~2 MiB** per UID with expired-first then LRU eviction.
- Offline mode: reads non-expired (and clearly labeled stale) cached records while **never** claiming cached entries are live.
