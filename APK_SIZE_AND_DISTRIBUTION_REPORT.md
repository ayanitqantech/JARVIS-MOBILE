# JARVIS Mobile — APK Size & Distribution Report

**Date:** 2026-12-28  
**Dataset Version:** `2026.12.28.1`  
**Packaging Strategy:** Permanent install-time bundling via `public/knowledge/builtin/` → `dist/knowledge/builtin/` → `android/app/src/main/assets/public/knowledge/builtin/`.

---

## 1. Measured Bundle Size Impact

| Artifact | Measured Size | Notes |
| :--- | ---: | :--- |
| Existing Android `assets/public/` baseline | `8.4 MB` | Prior built web assets + KaTeX fonts |
| New `dist/` (with Built-in Knowledge bundled) | `8.6 MB` | **Net increase: `+0.2 MB` (`~235 KB`)** |
| Packaged `manifest.json` | `13,315 B` (`13.0 KB`) | Dataset catalog + SHA-256 checksums + keywords |
| Packaged `shards/*.json.gz` (9 categories) | `221,626 B` (`216.4 KB`) | Gzip level 9, lazy-loaded per category |
| **Total Built-in Knowledge Runtime Payload** | **`234,941 B` (`229.4 KB`)** | **100% offline from first launch** |
| Companion SQLite FTS5 DB *(NOT bundled in APK)* | `2,080,768 B` (`2.0 MB`) | Stored under `data/builtin-knowledge/build/` for tooling/future native SQLite option |

---

## 2. APK & Android App Bundle (AAB) Packaging Assessment

- **Current compact dataset (`~229 KB`):**
  - Negligible APK growth (`< 0.25 MB` — well under typical mobile app budgets; ZIP/APK Deflate compression stores pre-gzipped `.json.gz` nearly verbatim with ~1:1 overhead).
  - Completely compatible with **standalone APK** distribution (GitHub Releases / direct install) AND **Google Play AAB**.
  - **Zero runtime downloads required** — offline knowledge works immediately on first launch.
  - Note: Android `android/app/src/main/assets/public/` was **not** overwritten during this turn; run `npm run cap:sync` before building the next APK.
- **Scaling guidance for larger future open-license dumps:**
  - **Up to ~15–20 MB compressed:** Still practical in a standalone APK (total APK growth ≤ 20 MB).
  - **20–100 MB compressed:** Consider Android App Bundle **Install-Time Play Asset Delivery** (`install-time` asset pack — still delivered automatically at install, up to 1 GB on Play Store) while documenting standalone APK limits.
  - **> 100 MB (e.g., full Wikipedia/Wikidata dumps):** Requires either Play Asset Delivery or an explicitly authorized future Cloud Knowledge Gateway (`cloud_gateway` stub already defined). Never silently switch an offline-required build to runtime downloading without user approval.

---

## 3. Unverified Items

- No Gradle APK/AAB build was run in this container (no Android SDK/JDK build invoked).
- Physical Android device install size, startup time, RAM peak, and battery usage remain **unverified**.
