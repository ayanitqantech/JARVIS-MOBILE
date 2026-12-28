# Phase 3 Remediation Roadmap

This roadmap records audit recommendations only. No fix was implemented.

## Priority 1 — Make certificate verification fail closed

**Finding:** P3-S-01, LOW. **Files:** `android/app/src/main/java/com/ayanitqantech/jarvis/AppUpdatePlugin.java:470-480`.

Reject update verification if either installed or APK signer digest is missing or invalid. Compare only two normalized 64-character SHA-256 values. Add native tests for unavailable signer data, malformed values, mismatch, and match. Preserve Android PackageManager installer enforcement as a second boundary.

## Priority 2 — Decide Android backup policy for account state

**Finding:** P3-S-02, LOW. **Files:** `AndroidManifest.xml:4-15`, `backup_rules.xml`, `data_extraction_rules.xml`, local persistence in `src/services/localAccountStore.ts`.

Inventory persisted domains and identify which user/account state is eligible for system backup. Use an explicit allowlist or exclude sensitive account state, then validate both cloud backup and device transfer on supported Android versions. Do not claim credential backup exposure until storage contents are verified.

## Priority 3 — Resolve verification blockers

1. Run the Android Debug build on CI-equivalent Java 21 and SDK 36.
2. Rerun the four failing tests after reviewing their assertions; do not alter product behavior solely to satisfy stale string matches.
3. Run the symlink regression test on a Windows environment with symlink privilege or on a supported Unix runner.
4. Build the server to a temporary output path or in an isolated checkout to avoid overwriting tracked `server.js`.
5. Complete device tests for native permissions, voice availability, installer confirmation and backup/restore.

## Priority 4 — Release and service verification

Use a controlled non-production release artifact and authorized test credentials to verify manifest signature, APK checksum, package/version metadata, certificate pin, redirect rejection and failure behavior. Validate each provider and fallback path against its intended service without exposing credentials. No production publish is required for these checks.

## Priority 5 — Performance follow-up

Investigate the 2,326.90 kB minified main web chunk (657.78 kB gzip) and Vite’s 500 kB warning using bundle analysis and runtime measurements. Any split or dependency change should be separately scoped and measured; no optimization was made during this audit.
