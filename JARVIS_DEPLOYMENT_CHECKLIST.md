# JARVIS Knowledge System — Authorized Deployment Checklist

> **Authorization Notice:** Do NOT execute deployment commands, modify Cloudflare production settings, set secrets, or push to GitHub until explicitly authorized by the project owner. Never paste or commit secret API keys into files or logs.

---

## Pre-Deployment Prerequisites (Code & Config)

- [ ] **Resolve P0 chat routing gap:** Wire normal chat search execution to `callBackendManagedSearch()` (for managed/free search) and read `loadSearchPreferences()` / `getSearchProviderApiKey()` (for BYOK mode) so Settings toggles and backend quotas actually take effect.
- [ ] **Review & apply standalone Durable Object patch:**
  ```bash
  git apply --check -p1 JARVIS_DURABLE_QUOTA_FIX.patch
  git apply -p1 JARVIS_DURABLE_QUOTA_FIX.patch
  ```
- [ ] **Verify patch tests after applying:**
  ```bash
  node --import tsx --test --test-force-exit tests/jarvisManagedAiWorker.test.ts tests/knowledgeSystem.test.ts
  npm run lint
  ```
- [ ] **Confirm Cloudflare SQLite Durable Objects eligibility:** Verify in the Cloudflare dashboard that Workers Free SQLite-backed Durable Objects are enabled for the account hosting `jarvis-managed-ai`.
- [ ] **Verify `wrangler.toml` preserves Free Plan defaults:**
  - `FIREBASE_PROJECT_ID = "gen-lang-client-0699154599"`
  - `ADMIN_UIDS` contains authorized UIDs only (no email-only admin auth)
  - `[[durable_objects.bindings]]` → `name = "QUOTA_LEDGER_DO"`, `class_name = "QuotaLedgerDurableObject"`
  - `[[migrations]]` → `tag = "v1"`, `new_sqlite_classes = ["QuotaLedgerDurableObject"]`
  - Default search quota remains **10 daily / 200 monthly** (UTC reset) unless explicitly overridden via `SEARCH_QUOTA_FREE_DAILY` / `SEARCH_QUOTA_FREE_MONTHLY` or `SEARCH_PLANS_JSON`.

---

## Secrets & Environment Setup (Run Manually by Owner)

Run inside `workers/jarvis-managed-ai/` using `npx wrangler`:

- [ ] Confirm `GROQ_API_KEY` is configured (required for Managed AI chat).
- [ ] Set optional Search Provider secrets as needed (never commit values):
  ```bash
  npx wrangler secret put FIRECRAWL_API_KEY   # Strongly recommended for production Worker egress IPs
  npx wrangler secret put TAVILY_API_KEY      # Optional fallback / secondary provider
  npx wrangler secret put EXA_API_KEY         # Optional fallback / secondary provider
  ```
- [ ] Set `ALLOWED_CORS_ORIGINS` only if extra web/preview domains must call the Worker (Android `https://localhost`, iOS `capacitor://localhost`, and `gen-lang-client-0699154599.web.app` are already built in).
- [ ] Do **not** print or inspect secret values in CI logs or chat transcripts.

---

## Staging Verification & Rollout

- [ ] **Dry-run bundle & binding validation:**
  ```bash
  npx wrangler deploy --dry-run --config workers/jarvis-managed-ai/wrangler.toml
  ```
  Confirm output lists `QUOTA_LEDGER_DO` (`QuotaLedgerDurableObject`) and migration `v1`.
- [ ] **Deploy to staging Worker first** (separate Worker name/env) and verify:
  - [ ] `GET /health` returns HTTP `200` with `maintenance: false`.
  - [ ] `GET /config` returns HTTP `200` with `searchQuota.free.dailyLimit === 10` and `monthlyLimit === 200`.
  - [ ] `GET /search/usage` without token returns HTTP `401`.
  - [ ] `POST /search` with valid Firebase ID token returns HTTP `200` and `quota.distributed === true`.
  - [ ] `POST /search` burst (>10 requests from same test UID) rejects excess requests with HTTP `429 SEARCH_QUOTA_EXCEEDED` and holds steady across different edge regions.
  - [ ] Duplicate `X-Request-Id` header across concurrent requests still reserves distinct server-side `reservationId`s and decrements quota accurately.
  - [ ] Induced upstream provider failure refunds logical quota (does not increment `dailyUsed`).
  - [ ] Induced DO error returns HTTP `503` (never HTTP `429`).
- [ ] **Deploy to production Worker** (`jarvis-managed-ai`) only after staging passes and owner approves:
  ```bash
  npx wrangler deploy --config workers/jarvis-managed-ai/wrangler.toml
  ```
- [ ] **Post-deploy smoke check:** Repeat `GET /health`, `GET /config`, unauthenticated `GET /search/usage` (`401`), `OPTIONS /search` CORS preflight (`204`), and one authenticated search confirming `quota.distributed === true`.

---

## Rollback Plan

- [ ] List recent deployments: `npx wrangler deployments list --config workers/jarvis-managed-ai/wrangler.toml`.
- [ ] Roll back immediately on elevated `5xx` or auth/CORS regressions:
  ```bash
  npx wrangler rollback --config workers/jarvis-managed-ai/wrangler.toml
  ```
- [ ] Note: Do not reuse or delete migration tag `v1` once applied on Cloudflare; future schema changes must add a new migration tag (`v2`, etc.).

---

## Android Release & Device Verification Checklist (Not Yet Executed)

- [ ] **Rebuild and sync Android web assets** (current `android/app/src/main/assets/public/` lacks the new `SearchKnowledgePanel` bundle):
  ```bash
  npm run cap:sync
  ```
- [ ] Build debug/staging APK on a configured Android SDK environment and install on a physical Android device (API 24+ / target API 36).
- [ ] Verify HTTPS-only search requests succeed with `usesCleartextTraffic="false"` and `allowMixedContent: false`.
- [ ] Verify `SearchKnowledgePanel` opens, refreshes `GET /search/usage` with real Firebase Auth, and reflects backend quota counts.
- [ ] Verify saving, masking, testing, and deleting a BYOK key persists across app restarts via `SecureKeyStorePlugin` (Android Keystore) and never writes keys to SQLite, `localStorage`, or logs.
- [ ] Verify `knowledge_cache` table initializes cleanly on both fresh install and upgrade from an existing `jarvis_mobile_local_v1` SQLite database.
- [ ] Toggle airplane mode: verify cached results load offline with clear cached/stale labels and "Clear Cache" removes entries cleanly.
- [ ] Confirm Bengali Wikipedia and English Wikipedia queries render Bengali script and citations properly on device.
