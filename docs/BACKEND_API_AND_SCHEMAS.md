# JARVIS Mobile — Backend API, Schemas & Milestone 8 Contracts (Milestones 2–7)

> **Scope notice:** This phase implements Milestones 2–7 across the Express backend (`server/`), client services (`src/services/`), shared TypeScript contracts (`src/types/platformMilestones.ts`), and `workers/jarvis-managed-ai/`. **Milestone 8 (JARVIS Central Admin UI / dashboard) is intentionally NOT built here.**
>
> **Worker distinction:**
> - `https://ayan-itqan-tech.ajmainadilyt.workers.dev/` — separate company website Worker (not modified).
> - `https://jarvis-managed-ai.ajmainadilyt.workers.dev` — `workers/jarvis-managed-ai/` Managed AI Worker (hardened & extended locally; **not deployed**).

## 1. Authentication & Authorization Boundary
- **Normal users (including unverified email/password and anonymous guest users):** Authorized via `requireAuthorizedFirebaseUser` for their own UID-scoped data (`/api/quota/status`, `/api/quota/history`, `/api/ads/*`, `/api/uploads/*`, `/api/notifications/*`).
- **Administrators (future Milestone 8 Central Admin):** Authorized strictly via `requireAdminFirebaseUser`, requiring:
  1. Valid Firebase ID token signature.
  2. Non-anonymous session (`sign_in_provider !== "anonymous"`).
  3. `email_verified === true`.
  4. Either exact Owner match (`uid === "sm5n8s1P24Q33sosr2tLVR0fEVv2"` **and** `email.toLowerCase() === "ajmainadil2000@gmail.com"`) or explicit UID membership in `ADMIN_UIDS`.

## 2. Milestone 2 — Central Configuration Architecture
- **GET `/api/platform/config`** (public, optional Bearer token): Returns `PublicPlatformConfigV2Response` with `configVersion`, `featureFlags`, `maintenance`, `appUpdate`, `providers`, `models.availability`, `quotas` (`admin` tier omitted for non-admins), `ads`, `notifications`, `uploads`, `retention`, `storage`, and active `announcements`.
- **GET `/api/platform/config/providers/health`** (public): Returns non-secret circuit-breaker health snapshots (`closed` / `open` / `half_open`, failure counts, average latency).
- **GET `/api/config`** (backward-compatible legacy route): Enriched with `configVersion` and `featureFlags`.
- **PUT `/api/platform/config`** (**Admin-only** — Milestone 8 contract): Validates, clamps, enforces security invariants (e.g., rejects enabling rewarded ads under `adsense_policy_blocked`), and bumps `configVersion`.
- Remote config **cannot** disable auth verification, UID ownership isolation, upload magic-byte checks, or secret redaction.

## 3. Milestone 3 — Server-Side AI Quota & Usage System
- **GET `/api/quota/status`**: Returns authoritative UTC daily/monthly quota snapshot including `dailyRewardBonus`, `dailyEffectiveLimit`, `dailyRemaining`, `monthlyRemaining`, `tokensUsedToday`, `tokensUsedThisMonth`, `byProviderToday`, and `byModelToday`.
- **GET `/api/quota/history?limit=50`**: Returns per-user usage ledger (`committed`, `released`, `failed_upstream`).
- **GET `/api/quota/admin/users/:uid`** (**Admin-only** — Milestone 8 contract): Inspects a specific user's quota & history.
- **Two-phase atomic reservation:** `reserveQuota()` → `commitQuota()` on upstream success **or** `releaseQuota()` on upstream failure/abort. Per-user async mutex prevents concurrent race bypasses.
- **Reset policy:** Strictly UTC (`00:00 UTC` daily, `1st of month 00:00 UTC` monthly).
- **429 payload:** `{ error, code, errorType: "quota", scope, resetAt, retryAfterSeconds?, remaining, limit, requestId }`.
- **Cloudflare Worker (`workers/jarvis-managed-ai/src/quotaTracker.ts`):** Mirrors UTC reserve/commit/release inside each isolate with zero paid bindings. Because Cloudflare free tier does not include cross-edge persistent state without KV/Durable Objects, global cross-region quota durability requires plugging in KV/DO later or routing quota-strict calls through Express/Firestore.

## 4. Milestone 4 — Rewarded Ads (Policy & Verification Notice)
- **GET `/api/ads/reward/status`**: Returns availability, `providerMode`, daily limits, remaining rewards today, cooldown, and policy notice.
- **POST `/api/ads/reward/session`**: Issues a short-lived server-generated nonce-bound `RewardedAdSession`.
- **POST `/api/ads/reward/verify`**: Verifies completion server-side via HMAC-SHA256 (`sessionId:uid:nonce:transactionId`), rejects expired/replayed/invalid transactions, enforces daily cap & cooldown, and credits verified bonus requests directly into Milestone 3 `ServerQuotaService`.
- **GET `/api/ads/reward/history?limit=50`**: Returns transaction ledger (`granted`, `rejected_duplicate`, `rejected_invalid`).
- **Current status & AdSense policy note:** All advertising defaults to `providerMode: "disabled"` and `enabled: false` (no ad SDKs installed, no ad network requests). Google AdSense is not used inside WebViews because it prohibits incentivized/rewarded clicks and provides no cryptographic SSV callback. `admob_ssv_contract` is preserved as an inactive contract only and is blocked from being enabled until a live ECDSA verifier is built. Never grant rewards from client claims alone. See `docs/ADS_IMPLEMENTATION_PLAN.md` for the full plan.

## 5. Milestone 5 — Image & File Upload Management
- **POST `/api/uploads`**: Accepts `{ fileName, mimeType, base64Data, kind? }`. Validates size cap, extension allowlist, MIME allowlist, **magic-byte signature** (PNG, JPEG, WebP, PDF, UTF-8 text/JSON; rejects PE/ELF/ZIP/NUL-byte smuggling), MIME-to-extension match, per-user file count cap, and per-user storage budget. Computes SHA-256 checksum.
- **GET `/api/uploads`**: Lists active uploads and storage usage summary for the authenticated UID only.
- **GET `/api/uploads/:fileId/download?uid=&exp=&sig=`**: Serves file with `X-Content-Type-Options: nosniff` only after timing-safe HMAC-SHA256 signature & expiry verification.
- **DELETE `/api/uploads/:fileId`**: Deletes file & metadata scoped strictly to the owning UID.
- **Spark-compatible note:** Defaults to sandboxed local disk (`UPLOAD_STORAGE_DIR` or OS temp dir) aligned with `binaryStorageMode: "local_only"` in `firestore.rules`. Firebase Storage remains optional via future adapter if Blaze plan & bucket rules are configured.

## 6. Milestone 6 — Notification Infrastructure
- **POST `/api/notifications/devices`**: Registers/refreshes a push token (`android` / `ios` / `web`) under the user's UID with bounded multi-device eviction.
- **GET `/api/notifications/devices`**: Lists registered devices (tokens masked).
- **DELETE `/api/notifications/devices/:deviceId`**: Unregisters a device.
- **GET / PUT `/api/notifications/preferences`**: Reads/updates per-category opt-ins (`announcements`, `app_updates`, `quota_alerts`, `reward_alerts`, `system_alerts`).
- **GET `/api/notifications/history?limit=50`** & **POST `/api/notifications/history/:notificationId/read`**: Manages user notification history.
- **POST `/api/notifications/admin/dispatch`** (**Admin-only** — Milestone 8 contract): Dispatches targeted or broadcast notifications with strict deep-link validation (`jarvis://` or `https://` only) and automatic invalid-token cleanup.
- **FCM setup note:** Android FCM push requires `google-services.json`, Capacitor push plugin configuration, and server-side `FCM_PROJECT_ID` + `FCM_SERVICE_ACCOUNT_JSON`. When absent, dispatch honestly records `queued_unconfigured` and never fakes delivery success.

## 7. Milestone 7 — AI Provider & Backend Reliability
- `X-Request-Id` tracing middleware attached across all `/api/*` routes and `jarvis-managed-ai` Worker responses (sanitized inbound IDs or freshly generated).
- Secret-redacting structured logger (`logStructured` + `redactSecrets`) masks Bearer tokens, API key prefixes, and query secrets.
- Per-provider circuit breaker (`closed` → `open` → `half_open` → `closed`), bounded exponential backoff retries respecting `Retry-After`, fallback ordering (`selectAvailableFallbackProviders`), model availability gating, and normalized error responses (`NormalizedApiErrorResponse`).
- Wired into `server/providers/universalProxy.ts` so upstream failures release reserved quota and trip circuit breakers safely.

## 8. Required Manual Setup Before Production Deployment
1. Set server environment variables (never commit secrets): `ADMIN_UIDS`, `REWARD_SIGNING_SECRET`, `UPLOAD_SIGNING_SECRET`, `UPLOAD_STORAGE_DIR`, and optionally `FCM_PROJECT_ID` / `FCM_SERVICE_ACCOUNT_JSON`.
2. Decide on persistent backing store when moving beyond single-instance Express / free Cloudflare Worker isolates (e.g., Firestore Admin SDK, Cloudflare KV/Durable Objects, or Cloud Storage).
3. For Android native push notifications, add `google-services.json` and install/sync Capacitor Push Notifications in a separate approved step.
4. For production rewarded ads, integrate Google AdMob SSV callback verification (do not use AdSense for rewarded incentives).
