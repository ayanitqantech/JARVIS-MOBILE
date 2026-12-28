# JARVIS Mobile — Update 004
## Production Signing, Secure GitHub APK Updates & Security Hardening

- **Update ID:** update-004
- **Record type:** Implementation plan / execution specification
- **Status:** PLANNED — NOT IMPLEMENTED
- **Baseline branch:** `main`
- **Baseline commit:** `def5dcdc027cefe96281841aa38350e3b64504d1`
- **Application version:** Not assigned; update ID is documentation-only.
- **Physical test device:** NOT SPECIFIED. Do not assume or name any device.
- **Distribution target:** GitHub APK first; Google Play later, if approved.

> This document is a plan, not evidence that any feature is implemented, tested, built, or released. Preserve this record and create later update records rather than rewriting its history.

## 1. Goal

Prepare JARVIS Mobile for secure public GitHub APK distribution with automatic update discovery, explicit user consent, cryptographic verification, safe installation, and preservation of existing application data during normal in-place upgrades. Harden related application security and independently verify the result.

## 2. Baseline and evidence

The latest `main` commit at planning time is `def5dcdc027cefe96281841aa38350e3b64504d1` (2026-12-28). The repository already has an updater-related implementation and release workflow, including references previously observed in:

- `src/services/appUpdateService.ts`
- `src/components/settings/AppUpdatePanel.tsx`
- `android/app/src/main/java/com/ayanitqantech/jarvis/AppUpdatePlugin.java`

These paths are leads, not guaranteed current contracts. Inspect the current tree and trace the real execution path before editing.

A prior Claude static APK/repository review (not a runtime test) reported: inspected APK was debuggable and debug-signed; stable GitHub release was absent at review time; versionCode consistency needed review; manifest signature enforcement could be bypassed if its public key was absent; automatic update notification was incomplete; CSP and Android backup policy needed review; persistent-state encryption and Firebase API-key restrictions were unverified.

Existing protections reportedly include Android Keystore-backed API-key encryption, restrictive Firestore rules, server authentication checks, SSRF protection, SHA-256 updater support, certificate matching, and signed-release workflow elements. Reconfirm relevant code before relying on any claim.

## 3. Scope

### In scope

1. Production Release signing configuration and permanent signing-identity handling.
2. Monotonic versionCode/versionName management across Gradle and CI.
3. Mandatory signed update-manifest verification in Release builds (fail closed).
4. Hardening and completion of the existing updater, not a duplicate implementation.
5. Safe Debug-to-Release migration planning and explicit data backup/restore assessment.
6. GitHub Actions signed APK build and stable-release artifact/manifest workflow.
7. Automatic update checks and user-visible update notification.
8. Download progress, retry/error handling, integrity/authenticity checks, and Android installer handoff.
9. CSP, Android backup/data-extraction rules, persistent-state protection, Firebase key restriction review.
10. Independent security, regression, build, and available Android runtime verification.
11. A future Google Play distribution plan using Play In-App Updates, not the custom GitHub APK installer for Play-distributed builds.

### Out of scope unless separately approved

- Publishing a production GitHub Release or Play Store release.
- Creating, rotating, replacing, uploading, or disclosing production signing keys.
- Changing package/application ID or signing identity.
- Uninstalling the currently installed app or instructing the user to do so.
- Destructive database migrations or deleting user data.
- Broad UI redesign, unrelated refactoring, new agent features, Firestore schema/rules changes, or unrelated backend changes.
- Assuming or selecting a physical test device.

## 4. Tool ownership and handoff

| Phase | Primary tool | Responsibility |
|---|---|---|
| 1 | Google AI Studio | Basic application/Android implementation: signing configuration, versioning, mandatory manifest verification, updater foundation, migration preparation |
| 2 | Antigravity | Integration: CI/release workflow, GitHub stable-release pipeline, automatic update orchestration, popup, download/verification/install flow |
| 3 | Codex preferred; Antigravity fallback | Independent security verification, targeted fixes if authorized, regression and release-readiness assessment |

Do not duplicate completed work between tools. Codex's role is independent verification, not reimplementation. If Codex is unavailable or usage-limited, use Antigravity.

## 5. Phase 1 — Foundation & basic implementation (Google AI Studio)

### 5.1 Release signing

- Inspect Gradle signing configuration, build variants, CI workflows, package identity, and current APK certificate behavior.
- Separate Debug and Release signing.
- Release builds must never silently fall back to debug signing.
- Use protected CI secrets or secure local configuration; never commit keystores, passwords, private keys, or signing files.
- Keep the production signing identity permanent and consistent across future GitHub APK updates.
- Do not generate/replace the production key or change identity without explicit user approval.
- Provide a safe setup contract for the user's own machine/CI without asking the user to paste secrets into chat or source code.

### 5.2 Version management

- Identify the authoritative version source and all Gradle/CI overrides.
- Ensure every published update has a strictly higher Android versionCode.
- Keep versionName and release metadata consistent.
- Reject accidental versionCode regression and duplicate release versioning.
- Do not assign an application version from this documentation ID or from example values.

### 5.3 Mandatory update-manifest verification

- Use the existing cryptographic implementation where sound.
- Release builds must embed/configure the correct public verification key through a safe, non-secret build configuration.
- A missing/empty/invalid public key in Release must fail closed.
- Reject unsigned, malformed, altered, wrongly encoded, or invalidly signed manifests.
- Never package the private signing key in the app.
- Preserve a controlled test strategy for Debug without weakening Release behavior.
- Document key format, signature algorithm, canonical payload rules, and rotation implications based on actual implementation.

### 5.4 Existing updater foundation

Trace and validate the full path: release discovery → manifest parsing → version comparison → URL validation → download → SHA-256 → manifest signature → package identity → signing certificate → Android installation handoff. Fix only verified defects; avoid duplicate services and unsafe URL handling.

### 5.5 Debug-to-Release migration and data safety

Android normally refuses an in-place update when signing certificates differ. Assess the actual installed Debug certificate and future Release certificate without exposing private material.

Inventory data categories and their real storage/backup mechanisms:
- Chat history and conversation metadata
- Memories and custom instructions
- Provider/model preferences
- BYOK credentials and secure-key storage
- Local databases and persistent state
- Other user-created content and settings

For each category document: storage location, encryption, backup inclusion/exclusion, exportability, restore mechanism, compatibility, and known limitations. Do not claim a complete backup unless every relevant store is covered and tested. Secrets must remain encrypted and must not be exported in plaintext.

Produce a migration procedure and recovery/rollback plan. Do not tell the user to uninstall or clear app data until they explicitly approve after reviewing the risks.

### Phase 1 acceptance criteria

- Release signing is explicit and cannot silently use debug credentials.
- Version source and CI behavior are consistent and monotonic.
- Release manifest verification fails closed when key/signature is absent or invalid.
- Existing updater path is understood and only necessary defects are changed.
- Data migration scope and limitations are documented.
- Relevant tests/typecheck/build pass where available; unavailable Android/keystore checks are clearly marked NOT RUN/BLOCKED.
- No production release is published.

## 6. Phase 2 — Integration & automatic update system (Antigravity)

### 6.1 GitHub Actions and stable release pipeline

- Build a signed Release APK using protected secrets.
- Validate package identity, signing certificate, versionCode, and artifact type.
- Generate SHA-256 and a digitally signed manifest using the established signing design.
- Publish APK, manifest, checksum, and release notes as stable release assets only through an explicitly authorized release action.
- Clearly distinguish stable releases from prereleases; production updater must not consume prereleases unless an explicit beta channel is designed and enabled.
- Never print secrets or signing material in logs.

### 6.2 Automatic discovery and notification

- Integrate update checking at an appropriate lifecycle point without blocking startup.
- Apply bounded timeouts, reasonable check frequency, network awareness, cancellation, and retry/backoff.
- Prevent duplicate popups and repeated checks.
- Handle offline, rate-limited, malformed, and unavailable release endpoints gracefully.
- Display current/latest version and meaningful release information.
- Provide explicit user choices such as **Update Now** and **Later**.

### 6.3 Download, verify, install

On user confirmation:
1. Download to an appropriate private/cache location with progress.
2. Handle cancellation, interruption, insufficient storage, and retry safely.
3. Validate manifest signature and freshness according to the defined protocol.
4. Validate APK SHA-256.
5. Validate package/application ID and version.
6. Compare APK signing certificate with the installed app and expected release identity.
7. Reject downgrade, wrong package, tampered artifact, invalid certificate, or any verification uncertainty.
8. Hand off to Android's supported PackageInstaller flow and show the system confirmation when required.
9. Report success/failure accurately and clean temporary files safely.

Never bypass Android's package installation protections or silently install without the required user consent.

### 6.4 Data continuity and distribution channels

- Normal in-place updates must retain app data by preserving package identity and signing identity.
- Do not promise data preservation for uninstall/reinstall or certificate migration.
- Keep GitHub APK updater behavior separate from Play Store behavior.
- For Play-distributed builds, plan/use Google Play In-App Updates and avoid custom APK installation as the Play update mechanism.
- Do not publish a real release or change production configuration without explicit user approval.

### Phase 2 acceptance criteria

- CI can produce and verify a correctly signed Release artifact in a non-production/test workflow.
- Stable/prerelease selection is deterministic.
- Signed manifest and APK checksum are generated and validated end-to-end.
- Update check, notification, download progress, cancellation/retry, and installer handoff are integrated.
- Invalid/tampered artifacts are rejected.
- No production release is published without approval.

## 7. Phase 3 — Security hardening & independent verification (Codex preferred; Antigravity fallback)

### 7.1 CSP

Design a policy compatible with the actual Vite/Capacitor runtime, Firebase, configured AI providers, Worker endpoints, and required assets. Avoid broad wildcards and unsafe directives where possible. Test the real application paths to avoid breaking legitimate functionality. Do not add a restrictive policy blindly.

### 7.2 Android backup and data extraction

Inspect manifest attributes and all applicable legacy/full-backup and Android data-extraction rules. Exclude credentials, cryptographic material, and sensitive state as appropriate while preserving safe user-data portability. Explain behavior across supported Android API levels. Do not disable all backup without evaluating migration needs.

### 7.3 Persistent state protection

Trace the actual file named `jarvis_persistent_state.json` (if it still exists), its contents, location, readers/writers, and current protections. Encrypt sensitive contents using an appropriate Android Keystore-backed design where needed. Plan backward-compatible migration, atomic writes, corruption handling, and recovery. Never discard legacy data silently.

### 7.4 Firebase API-key restrictions

Inspect repository configuration and document required Google Cloud/Firebase restrictions. Verify actual console settings only through authorized access. Distinguish repository evidence from console verification. Do not claim restrictions are active without evidence. Confirm package identity and applicable signing certificate fingerprints before recommending Android application restrictions.

### 7.5 Updater threat review

Test malformed manifests, missing keys, bad signatures, modified payloads, hash mismatch, wrong package, wrong certificate, downgrade, stale/replayed metadata, untrusted URLs/redirects, interrupted downloads, temporary-file attacks, and installer errors. Use bounded network behavior and fail closed.

### 7.6 Independent verification matrix

- Debug vs Release debuggable/signing/configuration comparison.
- Release APK package ID, versionCode, certificate, and artifact inspection.
- Manifest valid/invalid/missing-key tests.
- SHA-256 tamper rejection.
- Certificate/package mismatch rejection.
- Downgrade rejection.
- Stable vs prerelease selection.
- Offline/server error/rate limit/interrupted download/retry/cancellation.
- Data backup/restore integrity and secret protection.
- Regression checks for Managed AI, Personal BYOK, provider switching, model discovery, chat/history, voice, Firebase auth, built-in Knowledge, Web Search, agent orchestration, and settings.
- Run targeted tests first; run broader suites only when changed scope or evidence warrants them.

### 7.7 Physical Android testing

The physical test device is **NOT SPECIFIED**. Do not assume, name, or repeatedly nominate any device. Ask the user for the actual device only when physical testing is ready and device-specific details are genuinely required.

If no physical device is available to the tool, mark device tests **NOT RUN**. Do not represent emulator, static, mocked, or CI tests as physical-device verification.

### Phase 3 acceptance criteria

- Security changes preserve required application functionality.
- Independent tests include negative/adversarial cases.
- Build/signing/artifact checks are evidence-backed.
- Regression results are reported.
- Physical-device tests are reported only if actually performed.
- Remaining risks and blockers are explicit.
- Final status is one of: READY FOR CONTROLLED RELEASE / READY AFTER LISTED FIXES / NOT READY.

## 8. Global non-negotiable rules

### Repository and implementation
- Read `agentrules.md` and this update specification before work.
- Inspect current branch, HEAD, relevant files, call sites, tests, workflows, and actual execution path.
- Do not repeat a full repository audit when existing evidence is sufficient.
- No speculative edits, unrelated refactors, duplicate systems, or unnecessary dependencies.
- Preserve existing architecture, features, user data, provider separation, and security controls.
- Do not modify Firestore schema/rules or unrelated backend configuration without explicit approval.

### GitHub and release authorization
- No commit, push, merge, branch creation, tag, GitHub Release, or deployment without explicit user authorization for that action.
- Never force-push or rewrite shared history.
- Inspect final diff and status before any authorized commit.
- Never claim remote changes or releases without checking GitHub.

### Secrets and signing
- Never ask the user to paste private keys, keystores, passwords, or API secrets into chat.
- Never hardcode secrets, include private signing keys in APK/source, or expose credentials in logs/reports.
- Use protected CI secrets and secure local handling.
- Do not rotate or replace the production signing identity without explicit approval.

### Data and installation
- No uninstall, app-data clearing, destructive migration, or database reset without explicit user approval.
- Normal update must be same package identity and signing identity.
- Reject unverifiable update artifacts; fail closed.
- User confirmation is required before starting installation where Android requires it and before any sensitive/destructive action.

### Evidence and reporting
Classify every check as PASS, FAIL, NOT RUN, or BLOCKED. Include exact command/tool evidence where available. A successful web build is not an Android APK build; a successful APK build is not runtime verification; emulator testing is not physical-device testing. Never invent results.

### Efficiency
- Conserve Google AI Studio Free-tier usage.
- Use one consolidated, high-value implementation task per phase.
- Do not request repetitive audits or redundant reports.
- Do not rerun unchanged tests without a concrete reason.
- Produce concise deliverables; avoid documentation proliferation.
- Hand off only the relevant report, changed-file list, test evidence, and unresolved blockers to the next tool.

## 9. Risks and rollback notes

- **Signing identity mismatch:** Android may reject in-place update; uninstall can destroy private app data. Resolve migration before asking user to transition.
- **Lost production keystore:** Future updates may become impossible under the same package identity. Keep secure offline backups under user control.
- **Optional signature enforcement:** A missing key must never silently disable Release verification.
- **Version regression:** Android may reject or downgrade incorrectly; enforce monotonic versionCode.
- **Overly restrictive CSP/backup rules:** May break provider connectivity or safe data recovery; test all affected paths.
- **Encryption migration failure:** Could make existing local state unreadable; preserve original data and implement recoverable migration.
- **Rollback:** Prefer a new reviewed revert/fix commit or previous compatible signed APK. Do not downgrade via updater if version policy forbids it. Preserve user data and never rewrite shared history.

## 10. Completion checklist

- [ ] Phase 1 implemented and accepted
- [ ] Production signing identity safely established by the user
- [ ] Version management verified
- [ ] Release manifest verification mandatory and fail-closed
- [ ] Debug-to-Release data migration plan reviewed and approved
- [ ] Phase 2 integration completed
- [ ] CI signed artifact verified
- [ ] Stable release workflow verified without publishing production release
- [ ] Automatic update UX verified
- [ ] Download, integrity, authenticity, and installation flow verified
- [ ] Phase 3 security hardening completed
- [ ] Independent security tests completed
- [ ] Regression tests completed
- [ ] Physical device and device identity recorded only if actually tested
- [ ] User approves production release

**Current status: PLANNED. No implementation or release is implied by this document.**
