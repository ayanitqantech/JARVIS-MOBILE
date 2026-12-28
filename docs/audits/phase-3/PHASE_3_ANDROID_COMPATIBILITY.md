# Phase 3 Android Compatibility

## Configuration observed

- `android/build.gradle`: Android Gradle Plugin **8.13.0**.
- `android/gradle/wrapper/gradle-wrapper.properties`: Gradle **8.14.3**.
- `android/variables.gradle`: compile SDK **36**, target SDK **36**, minimum SDK **24**.
- `.github/workflows/android-apk.yml:89-103`: CI selects Temurin **21** and installs Android platform/build-tools 36.
- Application ID: `com.ayanitqantech.jarvis` (`android/app/build.gradle`).

## Local build status

**BLOCKED; no Gradle build was run.** Both `ANDROID_HOME` and `ANDROID_SDK_ROOT` were unset. `java` resolves to the Oracle Java 8 path shim at `C:\Program Files (x86)\Common Files\Oracle\Java\java8path\java.exe`; a compatible JDK was not available/verified. No SDK availability or emulator/device was established. The repository’s own CI configuration supplies Java 21 and SDK 36.

Safe resolution: provision a supported JDK consistent with CI (Temurin 21), Android SDK platform 36 and build-tools 36.0.0; set the SDK environment variable; then run `android\gradlew.bat assembleDebug --no-daemon` from the Android project. This audit did not install tools or alter environment configuration.

## Signing and release

Release signing inputs are read from environment/Gradle properties and the build script blocks release tasks when the production signing configuration or pinned manifest public key is missing. Signing credentials were not inspected or printed. No release APK was built, signed, published, or installed.

## Platform findings

- Android manifest disables cleartext traffic and requests microphone, internet, notifications and package-install permission.
- Backup is enabled. Current rules omit only selected Keystore preferences and the APK update directory; see P3-S-02.
- `NativeSpeech` is declared in TypeScript but no Android Java implementation is present. Android native voice recognition through this bridge is not verified and should be treated as a platform limitation.
- No physical-device microphone, install-permission, APK installer, file-provider, lifecycle, or backup/restore test was possible.
