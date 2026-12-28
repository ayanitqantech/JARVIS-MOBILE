# Phase 3 Test Results

Executed 2026-12-28 in `E:\JARVIS-MOBILE`. Dependencies were already present; no dependency was installed. Tests used local fixtures. Network-dependent Firebase paths emitted DNS/offline warnings and are not counted as live service validation.

## Build and focused tests

| Command | Result |
|---|---|
| `npm run lint` | **PASS**, exit 0 (`tsc --noEmit`). |
| `npm run build:web` | **PASS**, exit 0; 2,280 modules transformed. Vite warned about native config-loader compatibility (`__dirname`, extensionless import) and a 2,326.90 kB minified JS chunk. |
| `node --import tsx --test tests/phase2IntegrationAndLocalAgents.test.ts` | **PASS**, 7/7. Firebase emitted offline DNS warnings in a background path; no live Firebase success claimed. |
| `node --import tsx --test tests/phase1ProductionBlockers.test.ts` | **PASS**, 5/5. |
| `node --import tsx --test tests/builtinKnowledge.test.ts` | **PASS**, 8/8. |
| `node --import tsx --test tests/webSearchIntegration.test.ts` | **PASS**, 7/7; Firebase offline warnings. |
| `node --import tsx --test tests/webSearchAgent.test.ts` | **PASS**, 14/14. |
| `node --import tsx --test tests/securityAuditRegressions.test.ts` | **FAIL**, 1 fixture blocked: Windows sandbox returned `EPERM` creating a symlink in the upload security test at `tests/securityAuditRegressions.test.ts:124`. This is an environment blocker, not evidence that the product assertion failed. |
| `node --import tsx --test --test-force-exit tests/*.test.ts` (equivalent explicit file list) | **FAIL**, 285 pass / 4 fail of 289 tests; 51 suites. Exact failures below. |

## Aggregate failures

1. `tests/authSystemUpgrade.test.ts:118` — “login form stays unrestricted…” brittle exact source-string assertion did not match current `AuthFlowScreens.tsx` text. The test does not establish a runtime login failure.
2. `tests/authSystemUpgrade.test.ts:132` — Firestore rules source-string assertion did not match current `firestore.rules` formatting/content. This is a failed source contract assertion; it is not an emulator security-rule result.
3. `tests/securityAuditRegressions.test.ts:124` — symlink fixture creation failed with `EPERM` under the Windows sandbox; subsequent assertions in that test were not run.
4. `tests/webSearchToggle.test.ts:557` — exact source-string assertion expecting `setWebSearchMode(false);` followed by `onNewChat();` did not match current chat source. This is not an observed toggle runtime failure.

The test failures were not repaired because this is audit-only. The full-suite failure status remains material even where source-text checks appear stale.

## Server build

The configured `build:server` script writes over tracked root `server.js`. It was not run because doing so would overwrite an existing repository file during an audit. The existing `tests/phase1ProductionBlockers.test.ts` passed its compiled-server startup test against the current `server.js`; this does not establish that rebuilding from `server.ts` succeeds. A clean temporary-output build was not completed.

## Android build

**NOT RUN / BLOCKED.** `ANDROID_HOME` and `ANDROID_SDK_ROOT` are unset. The discovered `java` command resolves to `C:\Program Files (x86)\Common Files\Oracle\Java\java8path\java.exe`, a Java 8 path shim, not a verified compatible JDK. The repository workflow uses Temurin 21 and Android SDK 36; the project uses Android Gradle Plugin 8.13.0 and Gradle 8.14.3. No release build or signing operation was attempted.

## Additional probes

- Calculator direct probe: `-2^2` → `-4`; `2^3^2` → `512`; `1/0` and `sqrt(-1)` rejected; `2**3` rejected.
- Manifest digest probe: both `public/knowledge/builtin/manifest.json` and `android/app/src/main/assets/public/knowledge/builtin/manifest.json` hash to `f766741a822ba14dd8de77da907b5915a60a8103db06c8a8a5c2003397ad1344`, equal to the pin.

## Not run

No live provider, Firebase, web search, APK release, native Android install, voice/microphone, backup/restore, emulator/device, or production credential test was run. No workflow was dispatched.
