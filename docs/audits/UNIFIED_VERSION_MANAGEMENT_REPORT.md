# Unified Android Version Management Report

**Repository:** `ayanitqantech/JARVIS-MOBILE`
**Branch at audit:** `main`
**Starting HEAD:** `7c658bc63b7a446acafa400fa057266316fb04c9`
**Audit date:** 2026-12-29

## Initial architecture findings

- `android/app/build.gradle` used a local fallback of `versionCode 3` and `versionName 1.2.0`, but also accepted `JARVIS_VERSION_CODE` and `JARVIS_VERSION_NAME` project properties or environment variables. It checked a lower bound through `JARVIS_MIN_VERSION_CODE`.
- `.github/workflows/android-apk.yml` independently resolved versions from `100 + github.run_number`, manual inputs, and `v*` tags. `.github/workflows/android-apk-build.yml` separately used `100 + github.run_number` and `1.2.<run_number>`, also with manual inputs.
- Both workflows passed the generated values to Gradle. The release workflow then verified APK metadata and created the signed update manifest using workflow outputs. Android update verification already checked the signed manifest, checksum, package identity, increasing versionCode, and signing certificate.
- GitHub had no latest stable production release. Published Android releases observed during this audit were debug pre-releases. The latest successful published debug build was run 36. The old workflow formula assigned code 136 (`100 + 36`). The configured versionName baseline remains `1.2.0`; central code starts at 137 to keep subsequent APKs newer than that published debug build.
- Debug and Release variants shared the app module's resolved version, but CI overrode the local fallback. This let Android Studio, Gradle CLI, manual CI builds, and tag builds disagree.

## Files changed and created

**Modified**

- `.github/workflows/android-apk.yml`
- `.github/workflows/android-apk-build.yml`
- `android/app/build.gradle`
- `android/build.gradle`

**Created**

- `android/version.properties`
- `android/versioning.gradle`
- `android/scripts/version-config.mjs`
- `android/scripts/version-config.test.mjs`
- `docs/VERSION_MANAGEMENT.md`
- `docs/audits/UNIFIED_VERSION_MANAGEMENT_REPORT.md`

## Final architecture

`android/version.properties` is authoritative:

```properties
VERSION_CODE=137
VERSION_NAME=1.2.0
```

Gradle reads it during configuration and applies the same values to Debug and Release. The shared Gradle parser requires both values, validates a positive Android 32-bit code and strict SemVer, and rejects malformed, duplicate, unknown, or missing properties. Overflow is checked before conversion to Android's `int` versionCode.

The explicit `printVersion`, `bumpPatch`, `bumpMinor`, and `bumpMajor` tasks read or update that file. Bumps increment VERSION_CODE exactly once; the file update uses a same-directory temporary file and atomic replacement where supported, with a Gradle-local file lock for concurrent bump tasks. APK build tasks never bump the version. A bump and APK build in the same Gradle invocation are rejected because Gradle has already loaded the version for that invocation.

GitHub Actions reads the same file through `android/scripts/version-config.mjs`. Manual version inputs remain for compatibility but must match the file. A production `v*` tag must equal `v${VERSION_NAME}`. The workflows no longer synthesize versions from run numbers. Existing triggers, signing inputs, artifact names, and release publication steps remain in place.

The release workflow's APK metadata checks compare package ID, versionCode, and versionName to the resolver outputs. It builds the update manifest from those same outputs, the APK checksum, and signer digest. Existing ECDSA SHA-256 signing and client public-key verification code were not changed.

## Validation evidence

| Check | Result |
|---|---|
| `node --test android/scripts/version-config.test.mjs` | **PASS**, 6/6. Covers valid SemVer, missing/duplicate/unknown/malformed properties, invalid and overflowing code, invalid SemVer, manual input matching, and tag matching. |
| `node android/scripts/version-config.mjs` | **PASS**, resolved `VERSION_CODE=137`, `VERSION_NAME=1.2.0`. |
| Gradle `printVersion` with JDK 21 | **PASS**, printed 137 / 1.2.0. A mismatching deprecated `-PJARVIS_VERSION_CODE` override was rejected with the intended error. |
| Gradle malformed configuration checks | **PASS**, missing VERSION_CODE, code overflow, invalid VERSION_NAME, and malformed property syntax each failed with the expected clear message. |
| Gradle version increments | **PASS**, verified `137 / 1.2.0 → 138 / 1.2.1 → 139 / 1.3.0 → 140 / 2.0.0`; restored the original version file after testing. |
| Failed bump safety | **PASS**, an invalid code caused `bumpPatch` to fail and left the invalid test input byte-for-byte unchanged; the original file was restored. |
| `npm run lint` | **PASS**, `tsc --noEmit`, exit 0. |
| Full TypeScript suite, elevated run | **PASS**, 292/292, 51 suites, 0 failed, 0 skipped. The first sandboxed run was 291/292 because Windows symlink fallback returned 404 instead of the expected 403; the focused security test and full rerun outside the sandbox passed through the documented EPERM `lstatSync` fallback. |
| `gradlew.bat testDebugUnitTest assembleDebug --rerun-tasks --no-daemon` with JDK 21 | **PASS**, `BUILD SUCCESSFUL`, 172 actionable tasks executed. JUnit XML: certificate tests 6/6 and existing example test 1/1, with no failures, errors, or skips. |
| Debug APK metadata via `aapt2 dump badging` | **PASS**, package `com.ayanitqantech.jarvis`, versionCode 137, versionName 1.2.0. The central properties file remained 137 / 1.2.0 after the ordinary build. |

The default sandbox could not access Gradle's wrapper lock file. Gradle checks and builds were rerun with the available project JDK 21 outside that sandbox. No production signing values were available in the local environment.

## Security and compatibility

- No signing keys, credentials, public keys, signature algorithms, package identifiers, or update-verification implementation were changed.
- Old Gradle `JARVIS_VERSION_CODE` and `JARVIS_VERSION_NAME` overrides now fail explicitly if supplied. Workflow inputs remain validation-only. `JARVIS_MIN_VERSION_CODE` remains an optional lower-bound guard.
- Secrets are referenced by existing GitHub secret names only; no values are logged or copied into the repository.
- The central code 137 is above the latest successful published debug code 136. Further releases still require an explicit version task and review; ordinary builds do not advance it.

## Remaining limitations

1. A signed Release APK and production update manifest could not be built because release keystore credentials, the manifest private signing key, and the update public key were unavailable locally. Production APK/manifest signature round-trip and installed release upgrade remain unverified here.
2. GitHub Actions workflows were statically reviewed and their resolver logic was tested locally; the modified workflows were not executed on GitHub during this implementation.
3. Android Studio itself was not launched. Its Gradle project now reads the root version configuration, and the same Gradle CLI configuration and Debug build were verified.
4. The workflows retain `v*` production tag triggering. A mismatched tag is rejected locally by resolver tests, but the rejection path has not been exercised in a GitHub Actions run.

## Final verdict

**CONDITIONALLY APPROVED** — centralized configuration, Gradle tasks, CI resolver logic, Debug APK metadata, and existing regression suites were verified. Production signed Release and GitHub-hosted workflow execution remain unverified because the required signing material and hosted run were unavailable.
