# Android Version Management

## Authoritative version

`android/version.properties` is the only version source:

```properties
VERSION_CODE=137
VERSION_NAME=1.2.0
```

`VERSION_CODE` must be a positive Android 32-bit integer (maximum `2147483647`). `VERSION_NAME` must be SemVer `MAJOR.MINOR.PATCH`, with optional valid prerelease and build metadata. Both keys are required; malformed, duplicate, unknown, or missing properties fail Gradle configuration with an error.

The name keeps the existing Gradle default `1.2.0`. The code is `137`: the previous CI workflow generated `100 + github.run_number`, and the latest successful published debug build was run 36 (code 136). Starting at 137 keeps a central build upgradeable from that debug APK. No stable production release was found during the version audit.

## Android Studio and Gradle builds

The Android root Gradle build reads `version.properties`, and the app module applies that resolved code and name to both Debug and Release variants. Android Studio and Gradle CLI builds use the same values. A regular build never changes the file.

PowerShell, from the repository root:

```powershell
Set-Location android
.\gradlew.bat printVersion --no-daemon
.\gradlew.bat assembleDebug --no-daemon
```

For a signed Release APK, configure the existing release signing environment variables and `VITE_UPDATE_MANIFEST_PUBLIC_KEY`, then run:

```powershell
.\gradlew.bat assembleRelease --no-daemon
```

Release signing credentials remain external to the repository. Gradle rejects incomplete signing configuration and never falls back to Debug signing.

## Explicit version increments

Only these explicit Gradle tasks update the file:

```powershell
.\gradlew.bat bumpPatch
.\gradlew.bat bumpMinor
.\gradlew.bat bumpMajor
```

Patch changes `1.2.0` to `1.2.1`; minor changes it to `1.3.0`; major changes it to `2.0.0`. Each task increments `VERSION_CODE` exactly once. It validates the current file, serializes concurrent version changes with a Gradle-local file lock, writes a same-directory temporary file, and replaces the properties file atomically where the filesystem supports it. A failed validation leaves the original file unchanged. Run a bump separately from any APK build task.

## GitHub Actions

Both `.github/workflows/android-apk.yml` and `.github/workflows/android-apk-build.yml` use `android/scripts/version-config.mjs` to read and validate the central file. They no longer derive version values from workflow run numbers. APK metadata verification uses those resolved outputs, and the production release workflow generates its update manifest from the same values.

The existing manual `version_code` and `version_name` inputs remain for interface compatibility, but are validation-only: a supplied value must equal the central file or the workflow fails. A `v*` release tag must be exactly `v${VERSION_NAME}`; tags never modify the version file. The `debug-*` pre-release tag and artifact naming behavior remains unchanged.

Gradle's old `JARVIS_VERSION_CODE` and `JARVIS_VERSION_NAME` project properties/environment variables are deprecated and rejected if set. Edit `android/version.properties` instead. `JARVIS_MIN_VERSION_CODE` remains an optional lower-bound guard.

## Update manifest compatibility

The production release workflow builds the APK with the central code/name, inspects APK metadata, and fails if either value differs. It then writes the manifest code/name from the same resolved workflow outputs, alongside the APK checksum and signing certificate digest. Existing ECDSA SHA-256 signing and public-key verification remain unchanged. The private manifest signing key remains a GitHub secret and is never written to this repository or logged.

The APK update service continues to verify the manifest signature, checksum, package identity, increasing versionCode, and APK signing certificate. VersionCode is the update ordering authority; versionName provides the displayed SemVer label.

## Common errors

- **Missing or malformed `version.properties`:** restore both required keys and use a positive 32-bit `VERSION_CODE` plus valid SemVer `VERSION_NAME`.
- **Manual workflow input mismatch:** clear the input or update `android/version.properties` in a separate reviewed change.
- **Release build blocked for signing:** configure the complete existing release signing environment and public update-manifest verification key; do not use a Debug key for Release.
- **Tag mismatch:** push only `v${VERSION_NAME}` for a production release. A tag does not bump or rewrite the central version.
- **Old Debug APK refuses an in-place update:** Android rejects downgrades. Central code 137 is above the latest successful published debug build's code 136; later builds must continue to increment centrally before publishing versions that need to update earlier installs.
