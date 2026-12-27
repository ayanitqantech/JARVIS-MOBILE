# JARVIS Mobile — APK Size Impact Analysis

**Document Status:** Pre-Implementation Baseline & Impact Estimate  
**Policy Reminder:** APK size is **not** the primary optimization target. Prioritize correctness, reliability, security, compatibility, and maintainability. Do not omit necessary dependencies solely to shrink the APK; evaluate real benefits and measure actual release builds after implementation.

---

## 1. Current Baseline Measurements `[VERIFIED]`

> **Note:** No compiled `.apk` or `.aab` exists in `android/app/build/outputs/` inside this workspace, and Android Gradle builds cannot be executed in this cloud environment. **Exact baseline APK size must be measured on the developer's Windows PC using Android Studio / Gradle before Phase 1 merges.**

Measured **source/asset sizes currently in the repository**:

| Asset / Directory | Measured Size | Notes |
| :--- | :--- | :--- |
| `android/app/src/main/assets/public/assets/` | `8.4 MB` | Bundled web build already synced to Android |
| — `android/app/src/main/assets/public/assets/aistudio/` | `5.0 MB` | Bundled static images (largest single asset group; duplicated in `public/assets/aistudio/` and `ios/App/App/public/assets/aistudio/`) |
| — `index-C4qKWR1b.js` | `2.3 MB` | Uncompressed JS bundle (React, Markdown, KaTeX, Firebase JS SDK, provider adapters) |
| — `index-oWXzPnL9.css` | `115 KB` | Bundled CSS (Tailwind + KaTeX styles) |
| — KaTeX font files (`woff2`/`woff`/`ttf`) | `~1.0 MB` | Remaining bytes inside `public/assets/` |
| `android/app/src/main/res/` | `431 KB` | Launcher icons & splash drawables |
| `android/app/src/main/java/` | `61 KB` | 5 Java source files (4 custom Capacitor plugins + `MainActivity.java`) |
| `node_modules/@capacitor` (unbundled pkg dir) | `2.3 MB` | Not all shipped in APK — Gradle compiles only Android AAR classes |
| `node_modules/@capacitor-community` (unbundled pkg dir) | `2.0 MB` | Includes SQLite Android native binaries (`libsqlcipher` / SQLite native libs inside AAR — major contributor to native `.so` size per ABI; exact APK contribution is `[UNVERIFIED]` until built) |

### Current Build Configuration (`android/app/build.gradle`) `[VERIFIED]`
- `minifyEnabled false` (no R8/ProGuard shrinking or obfuscation currently enabled in `release`).
- No `splits { abi { ... } }` configured.
- No resource shrinking (`shrinkResources`) enabled.
- `minSdkVersion = 24`, `compileSdkVersion = 36`, `targetSdkVersion = 36`.

---

## 2. Estimated Impact of Proposed Agent Ecosystem

These are **engineering order-of-magnitude estimates only** — NOT measured build numbers.

| Component | Implementation Type | New External Dependencies | Estimated Compressed APK Impact | Native `.so` / ABI Impact |
| :--- | :--- | :--- | :--- | :--- |
| Agent Core, Registry, Validator, Permission Manager, Orchestrator, Cache | Pure TypeScript (`src/services/agents/`) | **None (0)** | Negligible (tens of KB uncompressed JS, single-digit KB gzipped/APK-deflated) | **None** |
| Calculator Agent (custom Shunting-Yard parser) | Pure TypeScript | **None (0)** | Negligible (< 15 KB source) | **None** |
| Clock / Timer / Stopwatch Agent | Pure TypeScript (`Intl.DateTimeFormat`, `sqliteStore`) | **None (0)** | Negligible (< 15 KB source) | **None** |
| Unit Converter Agent | Pure TypeScript | **None (0)** | Negligible (< 15 KB source) | **None** |
| Weather Agent (Open-Meteo HTTPS) | Pure TypeScript (`fetch`) | **None (0)** | Negligible (< 20 KB source) | **None** |
| Web Search Agent + Wikimedia / DDG Instant / optional SearXNG adapters | Pure TypeScript (`fetch`) | **None (0)** | Negligible (< 25 KB source) | **None** |
| `AgentResultCard` + `AgentsSettingsPanel` UI | React + existing `lucide-react` & Tailwind | **None (0)** | Small (tens of KB JS) | **None** |
| **Optional** Android Location Plugin (`LocationManager`) | Small Java Capacitor plugin (Phase 4b, only if approved) | **None (0)** if using framework `android.location.LocationManager` | Negligible (~5–10 KB bytecode) | **None** |
| **Optional** Play Services Location (`play-services-location`) | Only if chosen over `LocationManager` | 1 Gradle dep | Moderate (evaluate if needed; avoid if `LocationManager` suffices) | None (DEX only, no `.so`) |
| **Avoided (per Locked Infrastructure Policy)** | Embedded Python / SearXNG runtime | **Rejected** | Would have added **50–150+ MB** | Huge per-ABI native footprint |

**Summary:** Phases 1–6 add **zero new npm dependencies, zero new native libraries (`.so`), and zero embedded runtimes**. Their expected impact is effectively negligible compared to the existing `5.0 MB` of static images in `public/assets/aistudio/` and existing Capacitor/SQLite native libraries.

---

## 3. APK vs. Android App Bundle (AAB) & ABI Considerations

1. **Universal Release APK (sideloading / GitHub Releases):**
   - Currently the primary distribution model (`AppUpdatePlugin.java` + `.github/workflows/android-apk-build.yml`).
   - Ships native `.so` libraries for **all** ABIs (`arm64-v8a`, `armeabi-v7a`, `x86_64`, etc.) bundled by dependencies such as `@capacitor-community/sqlite`.
   - Maximum compatibility across physical phones and emulators.
2. **Android App Bundle (AAB) (Google Play delivery):**
   - Recommended if/when publishing to Google Play: Play automatically delivers only the user device's ABI, screen density, and language slice, reducing download size without removing features or ABI support.
3. **Optional ABI Splits (if GitHub APK size ever becomes inconvenient):**
   - Gradle `splits { abi { enable true; include 'armeabi-v7a', 'arm64-v8a', 'x86_64'; universalApk true } }` allows smaller per-architecture APKs while keeping a universal fallback. Not required for the Agent Ecosystem itself.
4. **Separate Future Optimization Opportunities (out of scope for this task):**
   - Audit whether all `5.0 MB` of `public/assets/aistudio/` images are actively referenced at runtime (keep unused check separate so no feature/visual breaks).
   - KaTeX ships `.ttf`, `.woff`, **and** `.woff2` copies; modern Android WebView (`minSdk 24+`) supports `woff2`. Do not touch during Agent implementation unless separately tested.
   - Evaluate enabling R8 (`minifyEnabled true`) only with full Capacitor/plugin keep-rules verified on real hardware (especially reflection-based plugins).

---

## 4. Measurement Plan (After Implementation on Local Windows PC)

Record **measured** outputs here after running Gradle builds before Phase 7 sign-off:

| Metric | Baseline (Pre-Phase 1) | Post-Phase 6 | Delta | Status |
| :--- | :--- | :--- | :--- | :--- |
| `dist/` uncompressed total | *Measure locally* | *TBD* | *TBD* | `[UNVERIFIED]` |
| `app-release.apk` (universal) | *Measure locally* | *TBD* | *TBD* | `[UNVERIFIED]` |
| `app-release.aab` (if built) | *Measure locally* | *TBD* | *TBD* | `[UNVERIFIED]` |
| Android Studio APK Analyzer — `assets/public/` | `8.4 MB` (dir on disk) | *TBD* | *TBD* | Baseline dir measured |
| Android Studio APK Analyzer — `lib/` (per ABI) | *Measure locally* | *TBD* | *TBD* | `[UNVERIFIED]` |
| Android Studio APK Analyzer — `classes*.dex` | *Measure locally* | *TBD* | *TBD* | `[UNVERIFIED]` |

Recommended local commands (PowerShell / Bash on Windows PC):
```bash
npm run cap:sync
cd android && ./gradlew assembleRelease
ls -lh app/build/outputs/apk/release/
```
Inspect exact DEX/lib/asset breakdowns in **Android Studio → Build → Analyze APK…**.
