# Android Knowledge Asset Verification (`2026.12.28.2`)

## 1. Root Cause & Fix

The previous audit reported that Android asset files under `android/app/src/main/assets/public/knowledge/builtin/` were stale / missing relative to the rebuilt `public/knowledge/builtin/` directory.

Fix applied:
- Rebuilt `public/knowledge/builtin/` (`2026.12.28.2`) and generated `/src/services/knowledge/builtin/manifestPin.ts`.
- Executed `npm run cap:sync` (`vite build --mode android && npx cap sync android`), completing cleanly in **`0.16s`** (`dist/` built in `2.17s`, copied to Android assets in `21.96ms`).

## 2. Three-Way SHA-256 Parity Table

Verified across:
1. `public/knowledge/builtin/`
2. `dist/knowledge/builtin/`
3. `android/app/src/main/assets/public/knowledge/builtin/`

| File | Bytes | SHA-256 | Parity (`public` = `dist` = `android` = `manifest`) |
| --- | ---: | --- | --- |
| `manifest.json` | 13,108 | `f766741a822ba14dd8de77da907b5915a60a8103db06c8a8a5c2003397ad1344` | **MATCH** (`PINNED_MANIFEST_SHA256`) |
| `shards/mathematics.json.gz` | 22,133 | `8f584b3124a166c786c8cb95ebe8e65a73bb8877aad87743be0cea15dc86945d` | **MATCH** |
| `shards/science.json.gz` | 39,839 | `e142f1f480901a50daa0f98b45d2c94f7443da352a350f6a5db574cecc2fa0a0` | **MATCH** |
| `shards/computer_science.json.gz` | 23,742 | `72f720903ae19ce625a0931822e9699c95f4493d70de4952aec2cec7a2a49843` | **MATCH** |
| `shards/ai_technology.json.gz` | 19,077 | `0d29ca73a560125798a839f77977c3a3261dce786d46f58dc61203377d44918c` | **MATCH** |
| `shards/bangladesh.json.gz` | 37,845 | `25775fbbf3b56e5e032fb037790bcbe104c355d7df8c0f81011b9368bbabf702` | **MATCH** |
| `shards/world.json.gz` | 41,874 | `cb8267cbd66021a6b89601df4c7412ba153505b5cc135dff7f10ec42dbc02727` | **MATCH** |
| `shards/language.json.gz` | 17,180 | `662a24f673a49beafad3cc76b83d5dd797ea5a6d5efc13a5707737dbe16dbddc` | **MATCH** |
| `shards/education.json.gz` | 14,816 | `44894bdb47670473dac2c198e71faa82d371258ec22baff2b467786b7658a846` | **MATCH** |
| `shards/news_archive.json.gz` | 11,335 | `615b1d3e7cf7acb7dca5d9e3f75ea92e84c098e550e1bf1dda74568d89b5019f` | **MATCH** |
| **Total Packaged** | **240,949** | 9 shards (`227,841 B`) + manifest (`13,108 B`) | **100% VERIFIED** |

## 3. Gradle `ignoreAssetsPattern` Check

Checked `/android/app/build.gradle` line 48:

```groovy
ignoreAssetsPattern = '!.svn:!.git:!.ds_store:!*.scc:.*:!CVS:!thumbs.db:!picasa.ini:!*~'
```

Result: **PASS** — `.gz`, `.json`, and `knowledge/builtin/` are NOT excluded from Android APK asset packaging.

## 4. Automated Test Check

`tests/builtinKnowledge.test.ts` directly loads `android/app/src/main/assets/public/knowledge/builtin` and runs `verifyDatasetIntegrity()`, asserting `state === "verified"`, `manifestVerified === true`, `actualManifestSha256 === PINNED_MANIFEST_SHA256`, and all 9 shards verified (**passed**).

## 5. Unverified Android Steps (Environment Limitation)

The following steps **could not be executed** in this container and are explicitly marked **UNVERIFIED**:
- **Android Gradle APK build (`./gradlew assembleDebug` / `assembleRelease`)**: JDK (`java`/`javac`), `gradle`, `ANDROID_HOME`, and `ANDROID_SDK_ROOT` are not installed.
- **Physical Android device / emulator runtime verification** (WebView asset fetch, `DecompressionStream("gzip")` behavior, offline airplane-mode retrieval): no Android device or emulator is attached.

Recommended verification on a workstation with Android Studio / JDK 17+:
1. Run `cd android && ./gradlew assembleDebug`.
2. Inspect APK contents (`unzip -l app/build/outputs/apk/debug/app-debug.apk | grep knowledge/builtin`) to confirm `manifest.json` and all 9 `.json.gz` files are bundled.
3. Install on a device, enable airplane mode, open **Settings → Search & Knowledge**, confirm **Offline Ready** (`2026.12.28.2`), and run Integrity Check.
