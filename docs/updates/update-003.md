# JARVIS Mobile — Update 003

- **Record type:** Bug-fix implementation
- **Status:** MERGED TO MAIN — CI AND ANDROID APK BUILD PASSED
- **Baseline commit:** `9d473cbb96ea33dc1ddc25416ec5a26678deaaa4`
- **Feature branch:** `fix/byok-gemini-default-routing`
- **Pull request:** [#1 — fix(byok): stop forcing Gemini for Personal AI](https://github.com/ayanitqantech/JARVIS-MOBILE/pull/1) (merged)
- **Merge commit on main:** `e6a1d1eff822b45821b81fac20e13e1d4a3bbebd`
- **Android workflow:** [Run #19 — Android Debug APK Build](https://github.com/ayanitqantech/JARVIS-MOBILE/actions/runs/52141545052) — SUCCESS
- **APK pre-release:** [JARVIS Debug Build 19](https://github.com/ayanitqantech/JARVIS-MOBILE/releases/tag/debug-19-1)
- **APK asset:** `app-debug.apk` — 21,176,141 bytes
- **APK SHA-256:** `82bb04cf82fe1cf228fcfd1cbd5e6607186655abf1e4b36eeee7d8be9d7b2977`

## Goal

Repair Personal AI (BYOK) provider selection so an unconfigured default Gemini binding does not force Gemini API credentials when another Personal provider is already configured. Preserve strict separation from Managed AI.

## Findings

- Chat and reasoning capability defaults pointed to the built-in `gemini` instance, with `allowFallback: false`.
- Personal AI mode selection only changed the saved execution mode; it did not select a configured provider.
- Legacy Gemini migration and secure-key mirroring were missing.
- Managed AI credentials use a separate service/configuration path and are not used by the Personal BYOK routing path.

## Implemented changes

1. Migrate legacy Gemini API credentials into the canonical Universal Provider primary slot.
2. Restore legacy Gemini primary-slot mirroring for backward compatibility.
3. If the selected default provider requires a key and has no enabled key, route to an already-configured, capability-compatible Personal BYOK provider.
4. Keep normal provider-failure failover governed by existing user settings.
5. If no eligible Personal provider is configured, return an actionable configuration error without attempting the default Gemini endpoint.
6. Add regression tests for legacy Gemini migration, missing-default-key recovery, and no-key behavior.
7. Add the BYOK regression test command to the Android APK workflow before typecheck/build.

## Scope and safety

- No Managed AI credentials or `.env` configuration were changed.
- Explicit provider overrides remain strict.
- Normal provider failures continue to obey the existing fallback preference.
- No app version metadata was changed.

## Verification results

| Check | Result |
|---|---|
| Personal BYOK provider routing regression tests | **PASS** |
| TypeScript typecheck | **PASS** |
| Production web build | **PASS** |
| Web build output verification | **PASS** |
| Compiled bundle secret check | **PASS** |
| Capacitor Android sync and forensic asset verification | **PASS** |
| Firebase Android configuration validation | **PASS** |
| Android Debug APK Gradle build | **PASS** |
| APK identity, launcher, icons, web assets, and signing verification | **PASS** |
| APK pre-release publication | **PASS** |
| Physical-device Personal BYOK runtime test | **NOT RUN** |

Workflow run #19 completed successfully on `main` at merge commit `e6a1d1eff822b45821b81fac20e13e1d4a3bbebd`. All workflow steps, including APK build and APK verification, completed successfully.

## Risks and rollback

- Routing recovery is intentionally limited to a missing credential on the selected default provider; normal provider failures retain existing fallback policy.
- To revert this merged change without rewriting shared history, create a new branch from the current `main` and run:
  `git revert -m 1 e6a1d1eff822b45821b81fac20e13e1d4a3bbebd`
- Review the generated revert diff and CI results before merging the rollback PR.
- Keep this update record for diagnosis and rollback traceability.

## Completion checklist

- [x] Implementation reviewed
- [x] Regression tests pass
- [x] Typecheck passes
- [x] Web build passes
- [x] Android APK build and verification pass
- [x] Final diff reviewed
- [x] Pull request merged to main
- [ ] Physical-device runtime verification
