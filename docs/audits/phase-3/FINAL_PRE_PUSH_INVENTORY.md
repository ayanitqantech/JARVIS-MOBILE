# Final Pre-Push Repository Inventory

**Repository:** `ayanitqantech/JARVIS-MOBILE`  
**Branch:** `main`  
**Observed HEAD:** `61a05e9526720fdc7cbf53d399b5183b018ac5e9` (matches expected HEAD)  
**Staged changes (`git diff --cached`):** none  
**Existing stash:** `stash@{0}: On feat/provider-independence-search-auth: pre-main-switch-feat-provider-independence-20261228` (untouched)  
**Date:** 2026-12-28  
**Mode:** read-only inventory. No application files, tests, existing audit reports, Git history, index, or stash were modified. This inventory file is the only new file created.

---

## 1. Summary Counts

- **Tracked modified files (`M`):** 15
  - 13 with content diffs (`631 insertions(+), 57 deletions(-)`)
  - 2 knowledge manifests with zero content diff (EOL normalization only under `.gitattributes`)
- **Untracked files (`??`):** 25 (including this inventory report)
  - 1 `.gitattributes`
  - 13 local JetBrains/Android Studio `.idea/` files (6 under `.idea/`, 7 under `android/.idea/`)
  - 4 Phase 2 source files
  - 1 Phase 2 test file
  - 1 Phase 3 JUnit test file
  - 1 Phase 3 TypeScript test file
  - 4 Phase 3 audit/remediation reports (including this inventory report)

The filesystem also contains five ignored IDE files: `.idea/workspace.xml`, `android/.idea/gradle.xml`, `android/.idea/vcs.xml`, `android/.idea/workspace.xml`, and `android/.idea/caches/deviceStreaming.xml`. None is tracked or listed as an untracked file by Git. No IDE files are tracked.

---

## 2. Complete Classified Pending-File Inventory

### A. Phase 2 Implementation

| Status | Repository-Relative Path | Purpose |
|---|---|---|
| `M` | `.github/workflows/android-apk.yml` | Release APK verification step (`aapt2`/`apksigner` package ID, version, non-debuggable, `assets/public/index.html`, SHA-256 signing cert digest) and manifest generation updates (`+87/-?`). |
| `M` | `src/App.tsx` | Phase 2 update prompt banner integration and app shell wiring (`+65`). |
| `M` | `src/services/agents/agentOrchestrator.ts` | Lazy idempotent registration wiring for default agents (`+6/-?`). |
| `M` | `src/services/agents/bootstrapAgents.ts` | Registers `calculator`, `clock`, and `unitConverter` local agents alongside existing agents (`+40`). |
| `M` | `src/services/appUpdateService.ts` | Update check cadence, opt-in state, signing cert digest field, and manifest/prompt support (`+135/-?`). |
| `M` | `src/services/neural/neuralController.ts` | Local deterministic agent routing after `local_gate` and before web/provider routing (`+60/-?`). |
| `M` | `src/services/neural/requestClassifier.ts` | Deterministic classification rules for calculator, clock, and unit-conversion intents (`+106`). |
| `??` | `src/components/UpdatePromptBanner.tsx` | New UI banner component for opt-in app update prompts. |
| `??` | `src/services/agents/agents/calculatorAgent.ts` | New deterministic local calculator agent (bounded tokenizer/RPN, no `eval`). |
| `??` | `src/services/agents/agents/clockAgent.ts` | New deterministic local clock/time/timezone agent. |
| `??` | `src/services/agents/agents/unitConverterAgent.ts` | New deterministic local unit-converter agent. |
| `??` | `tests/phase2IntegrationAndLocalAgents.test.ts` | Phase 2 integration and local agent regression test suite (7 tests). |
| `??` | `.gitattributes` | Pins both SHA-256-pinned built-in knowledge manifests to `text eol=lf` and `*.gz` shards to `binary`. |
| `M` | `public/knowledge/builtin/manifest.json` | Zero content diff (`git diff -w` empty); SHA-256 matches pinned `F766741A822BA14DD8DE77DA907B5915A60A8103DB06C8A8A5C2003397AD1344`. |
| `M` | `android/app/src/main/assets/public/knowledge/builtin/manifest.json` | Zero content diff (`git diff -w` empty); SHA-256 matches pinned `F766741A822BA14DD8DE77DA907B5915A60A8103DB06C8A8A5C2003397AD1344`. |

### B. Phase 3 Security Remediation

| Status | Repository-Relative Path | Purpose |
|---|---|---|
| `M` | `android/app/src/main/java/com/ayanitqantech/jarvis/AppUpdatePlugin.java` | **P3-S-01:** Adds `SHA256_HEX_PATTERN`, `normalizeSha256Digest`, and constant-time fail-closed `doSigningCertificatesMatch`; rejects missing, malformed, or mismatched installed/archive digests and deletes staged APK (`+54/-?`). |
| `M` | `android/app/src/main/res/xml/backup_rules.xml` | **P3-S-02:** Converts API 23–30 backup rules to explicit two-entry allowlist (`file/Pictures` and `external/Pictures`), omitting sensitive/transient/Keystore/WebView/database/sharedpref domains. |
| `M` | `android/app/src/main/res/xml/data_extraction_rules.xml` | **P3-S-02:** Enforces identical explicit two-entry allowlist (`file/Pictures` and `external/Pictures`) for both `<cloud-backup>` and `<device-transfer>` (API 31+). |

### C. Phase 3 Tests

| Status | Repository-Relative Path | Purpose |
|---|---|---|
| `??` | `android/app/src/test/java/com/ayanitqantech/jarvis/AppUpdateCertificateVerificationTest.java` | 6 JUnit tests verifying digest normalization, null/empty/malformed/wrong-length rejection, missing digests, mismatches, and valid matches. |
| `??` | `tests/androidBackupPolicy.test.ts` | 3 regression tests verifying manifest wiring, exact allowlist (`file/Pictures` + `external/Pictures`), and exclusion of root/wildcard and sensitive domains across legacy, cloud backup, and device transfer. |
| `M` | `tests/authSystemUpgrade.test.ts` | Normalizes CRLF (`\r\n`) to LF (`\n`) for `AuthFlowScreens.tsx` and `firestore.rules` multi-line assertions (fixes 2 Windows failures; no assertions weakened). |
| `M` | `tests/securityAuditRegressions.test.ts` | Attempts real `fs.symlinkSync`; on Windows `EPERM`/`EACCES`, emits diagnostic note and uses `t.mock.method(fs, "lstatSync", ...)` to execute `SecureUploadService.verifySignedDownload`'s symlink-rejection guard (`403`) rather than failing on OS privilege limits. |
| `M` | `tests/webSearchToggle.test.ts` | Normalizes CRLF (`\r\n`) to LF (`\n`) for `ChatWorkspace.tsx` and `App.tsx` multi-line assertions (fixes 1 Windows failure; no assertions weakened). |

### D. Audit Reports and Documentation

| Status | Repository-Relative Path | Purpose |
|---|---|---|
| `??` | `docs/audits/phase-3/PHASE_3_REMEDIATION_COMPLETION_REPORT.md` | Complete Phase 3 remediation report, including Section 10 documenting the `external/Pictures` follow-up correction. |
| `??` | `docs/audits/phase-3/PHASE_3_FINAL_REMEDIATION_VERIFICATION.md` | Independent verification report identifying the `external/Pictures` backup-domain gap. |
| `??` | `docs/audits/phase-3/PHASE_3_FINAL_REMEDIATION_VERIFICATION_2.md` | Second independent verification report confirming `external/Pictures` fix passes static checks. |
| `??` | `docs/audits/phase-3/FINAL_PRE_PUSH_INVENTORY.md` | This read-only pre-push repository inventory report. |

### E. Unrelated or Potentially Unsafe Files (DO NOT COMMIT)

These 13 untracked files are **local JetBrains / Android Studio IDE configuration files** and must NOT be staged or pushed. The ignored IDE files noted above are also excluded from Git synchronization.

| Status | Repository-Relative Path | Purpose / Risk |
|---|---|---|
| `??` | `.idea/.gitignore` | Local IDE ignore rules. |
| `??` | `.idea/JARVIS-MOBILE.iml` | Local IDE module file. |
| `??` | `.idea/caches/deviceStreaming.xml` | Local IDE device streaming cache. |
| `??` | `.idea/misc.xml` | Local IDE project settings. |
| `??` | `.idea/modules.xml` | Local IDE module registry. |
| `??` | `.idea/vcs.xml` | Local IDE VCS mapping. |
| `??` | `android/.idea/.gitignore` | Local Android Studio ignore rules. |
| `??` | `android/.idea/AndroidProjectSystem.xml` | Local Android Studio project system config. |
| `??` | `android/.idea/compiler.xml` | Local Android Studio compiler settings. |
| `??` | `android/.idea/deploymentTargetSelector.xml` | Local Android Studio device/target selector state. |
| `??` | `android/.idea/migrations.xml` | Local Android Studio migration state. |
| `??` | `android/.idea/misc.xml` | Local Android Studio project config. |
| `??` | `android/.idea/runConfigurations.xml` | Local Android Studio run configurations. |

*(Note: The 13 `.idea/` files listed above match `git status --short --untracked-files=all` verbatim: 6 under `.idea/` and 7 under `android/.idea/`. `.idea/workspace.xml` exists but is ignored; it is listed separately above and is not untracked.)*

---

## 3. Security & Secrets Inspection Results

Scanned all 21 pending source, config, workflow, and test files for real credentials/secrets (`AIza...`, `sk-...`, `gsk_...`, `ghp_...`, `AKIA...`, private key headers, JWTs):

- **Real secrets / API keys / tokens found:** **NONE (0)**
- **Expected test-fixture matches (benign):**
  - `tests/securityAuditRegressions.test.ts:386` — synthetic token-pattern fixture used to test `redactSecrets()`; it is not a credential.
  - `tests/securityAuditRegressions.test.ts:392` — negative assertion verifying a private-key marker is redacted.
- **Generated / build artifacts tracked or pending:** None (`dist/` and Android `build/` outputs are gitignored).
- **Knowledge manifest integrity:** Both `public/knowledge/builtin/manifest.json` and `android/app/src/main/assets/public/knowledge/builtin/manifest.json` hash identically to `F766741A822BA14DD8DE77DA907B5915A60A8103DB06C8A8A5C2003397AD1344` and have zero content diff under `git diff -w`.

---

## 4. Build & Test Verification Summary

From the verified remediation and follow-up runs on this exact working tree:

- **TypeScript (`npm run lint` / `tsc --noEmit`):** **PASS** (0 errors)
- **Production web build (`npm run build:web`):** **PASS** (2,280 modules transformed; existing Vite chunk-size/config warnings remain)
- **Full TypeScript test suite (`tests/*.test.ts`):** **PASS** (292/292 tests, 51 suites, 0 failed, 0 skipped; note `securityAuditRegressions.test.ts` uses Windows `lstatSync` stub fallback on `EPERM`)
- **Android backup policy tests (`tests/androidBackupPolicy.test.ts`):** **PASS** (3/3)
- **Android JUnit (`AppUpdateCertificateVerificationTest`):** **PASS** (6/6, 0 failures, 0 errors, 0 skipped)
- **Android Debug build (`.\gradlew.bat testDebugUnitTest assembleDebug --no-daemon` with JBR 21 + SDK 36):** **PASS** (`BUILD SUCCESSFUL`)

---

## 5. Potential Risks Before / After Push

1. **Do NOT commit `.idea/` or `android/.idea/`.** They pollute the repository with machine-specific IDE state.
2. **Line-ending normalization on manifests:** Staging `public/knowledge/builtin/manifest.json` and `android/app/src/main/assets/public/knowledge/builtin/manifest.json` is safe (identical SHA-256) and should accompany `.gitattributes`.
3. **Unverified runtime items (not blockers for code sync, required before production release):**
   - Physical Android device/emulator test of Auto Backup and device-to-device transfer (`file/Pictures` + `external/Pictures`).
   - Kernel-level symlink rejection test on Linux/macOS CI (Windows denied `fs.symlinkSync` with `EPERM`).
   - Signed release APK upgrade flow on device.
   - `AppUpdatePlugin.java` invokes `targetFile.delete()` on certificate failure branches without checking the boolean return value (cleanup is attempted; rejection still occurs).
4. **Stash awareness:** `stash@{0}` remains intact; do not pop/drop it unless intentionally reviewing `feat/provider-independence-search-auth`.

---

## 6. Recommended Commit Grouping

1. **Commit 1 — `feat(phase2): integrate local agents, update prompt banner, and release APK verification`**
   - `.github/workflows/android-apk.yml`
   - `.gitattributes`
   - `public/knowledge/builtin/manifest.json`
   - `android/app/src/main/assets/public/knowledge/builtin/manifest.json`
   - `src/App.tsx`
   - `src/components/UpdatePromptBanner.tsx`
   - `src/services/agents/agentOrchestrator.ts`
   - `src/services/agents/bootstrapAgents.ts`
   - `src/services/agents/agents/calculatorAgent.ts`
   - `src/services/agents/agents/clockAgent.ts`
   - `src/services/agents/agents/unitConverterAgent.ts`
   - `src/services/appUpdateService.ts`
   - `src/services/neural/neuralController.ts`
   - `src/services/neural/requestClassifier.ts`
   - `tests/phase2IntegrationAndLocalAgents.test.ts`

2. **Commit 2 — `fix(security): harden update cert verification and Android backup allowlist (P3-S-01, P3-S-02)`**
   - `android/app/src/main/java/com/ayanitqantech/jarvis/AppUpdatePlugin.java`
   - `android/app/src/main/res/xml/backup_rules.xml`
   - `android/app/src/main/res/xml/data_extraction_rules.xml`
   - `android/app/src/test/java/com/ayanitqantech/jarvis/AppUpdateCertificateVerificationTest.java`
   - `tests/androidBackupPolicy.test.ts`

3. **Commit 3 — `test: normalize CRLF line-ending checks and handle Windows symlink EPERM`**
   - `tests/authSystemUpgrade.test.ts`
   - `tests/securityAuditRegressions.test.ts`
   - `tests/webSearchToggle.test.ts`

4. **Commit 4 — `docs(audits): add Phase 3 remediation reports and pre-push inventory`**
   - `docs/audits/phase-3/PHASE_3_REMEDIATION_COMPLETION_REPORT.md`
   - `docs/audits/phase-3/PHASE_3_FINAL_REMEDIATION_VERIFICATION.md`
   - `docs/audits/phase-3/PHASE_3_FINAL_REMEDIATION_VERIFICATION_2.md`
   - `docs/audits/phase-3/FINAL_PRE_PUSH_INVENTORY.md`

5. **Exclude from all commits:**
   - All 6 files under `.idea/`
   - All 7 files under `android/.idea/`
