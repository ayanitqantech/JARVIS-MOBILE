# JARVIS Mobile — Current Architecture Audit

**Document Status:** Architecture & Planning Audit (No Agent Implementation Started)  
**Scope:** Verified snapshot of the imported JARVIS Mobile repository  
**Epistemic Labels Used:** `[VERIFIED]` directly inspected in repository files/commands · `[ASSUMPTION]` reasonable inference not directly executed · `[LIMITATION]` confirmed gap or environment constraint · `[UNVERIFIED]` could not be tested in this environment

---

## 1. Git & Workspace State

- `[LIMITATION]` **No `.git` metadata in workspace:** Running `git status -sb`, `git branch -a`, and `git log -n 5 --oneline` returns `fatal: not a git repository (or any of the parent directories): .git`. Branch inspection, feature-branch creation, commit checks, and diff verification **cannot** be executed inside this AI Studio environment. All Git operations (inspecting `main`, creating a feature branch such as `feat/agent-ecosystem`, verifying working tree cleanliness) must be run on the developer's local Windows PC / GitHub clone before starting implementation.
- `[VERIFIED]` **Prior environment-compatibility fixes applied during import migration (pre-existing state before this audit):**
  - Removed `bun.lock` to standardize on npm.
  - Added missing env var names (`ALLOW_LOCAL_SANDBOX_UPLOADS`, `APP_URL`, `GEMINI_API_KEY`, `GOOGLE_CLOUD_PROJECT`) to `.env.example`.
  - Restored missing `src/components/settings/uiTokens.ts` (20 `UI_*` Tailwind token exports imported by 9 existing UI files including `src/components/ads/AdPlacementContainer.tsx` and 8 panels under `src/components/settings/`). With that file restored, `vite build`, `esbuild` server bundle, and `tsc --noEmit` succeed.
- `[VERIFIED]` **No source code modified for the Agent Ecosystem during this planning task.**

---

## 2. Verified Technology Stack

From `package.json`, `vite.config.ts`, `tsconfig.json`, `capacitor.config.ts`, and `android/variables.gradle`:

| Layer | Verified Technology / Version | Source |
| :--- | :--- | :--- |
| Frontend UI | React `19.0.1`, TypeScript `7.0.2`, Tailwind CSS `4.3.3` (`@tailwindcss/vite`), `lucide-react`, `motion`, `react-markdown`, `remark-gfm`, `remark-math`, `rehype-katex`, `rehype-highlight`, `katex` | `package.json` |
| Bundler | Vite `8.3.0` (`@vitejs/plugin-react` `6.1.1`) | `package.json`, `vite.config.ts` |
| Mobile Shell | Capacitor `8.6.2` (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`, `@capacitor/ios`), `@capacitor/app` `8.1.2`, `@capacitor-community/sqlite` `8.1.1` | `package.json`, `android/app/src/main/assets/capacitor.plugins.json` |
| Android SDK | `minSdkVersion = 24` (Android 7.0), `compileSdkVersion = 36`, `targetSdkVersion = 36`, `versionCode` default `3`, `versionName` default `"1.2.0"`, Java `21` (Capacitor build) | `android/variables.gradle`, `android/app/build.gradle`, `android/app/capacitor.build.gradle` |
| Backend Host | Node.js ESM + Express `4.21.2` (`server.ts`, compiled to `server.js` via `esbuild`), `@google/genai` `3.6.1`, `firebase-admin` `14.5.1` | `package.json`, `server.ts` |
| Client Auth & DB | Firebase JS SDK `13.4.0` (`firebase/auth`, `firebase/firestore`), project `gen-lang-client-0699154599`, named Firestore DB `ai-studio-jarvismobile-d0319bc1-8b21-4a04-ac29-8e23127cbe14` | `firebase-applet-config.json`, `src/services/firebaseClient.ts` |
| Edge Worker (Optional) | Cloudflare Worker (`workers/jarvis-managed-ai/`) with JWT verification, CORS, rate limit, Durable Object quota ledger | `workers/jarvis-managed-ai/src/*` |
| Test Suite | 23 unit/integration test files (`tests/*.test.ts`) + 2 emulator rule tests (`tests/emulator/*.emulator.test.ts`), executed with `tsx` / Node test runner | `tests/`, `package.json` |

---

## 3. Repository Structure Summary

- `src/App.tsx`: Top-level state machine, auth subscription, thread/message loading, SQLite hydration, voice hooks, mobile drawer/screen routing (`chat`, `voice`, `settings`, `profile`, `about`, `privacy`, `terms`, `upgrade`).
- `src/components/`: `ChatWorkspace.tsx`, `MarkdownMessage.tsx`, `VoiceOnlyScreen.tsx`, `SettingsView.tsx`, `MobileDrawer.tsx`, `AuthFlowScreens.tsx`, `AccountProfileScreen.tsx`, `AboutScreen.tsx`, `LegalDocumentScreen.tsx`, `ErrorBoundary.tsx`, `JarvisOrb.tsx`, `ads/`, and `settings/`.
- `src/services/`:
  - `neural/`: `neuralController.ts`, `requestClassifier.ts`, `privacyFilter.ts`, `types.ts`
  - `routing/`: `capabilityRegistry.ts`, `dynamicModelRouter.ts`, `routingEngine.ts`
  - `providers/`: `universalProviderService.ts`, `universalHttp.ts`, `universalModelRegistry.ts`, `providerRegistry.ts`, `geminiProvider.ts`, `groqProvider.ts`, `openaiProvider.ts`, `modelCache.ts`, `systemPromptBuilder.ts`, `officialKeyLinks.ts`, `types.ts`, and `adapters/` (6 adapters)
  - `managed/`: `managedAiService.ts`, `managedConfig.ts`, `managedUsageService.ts`
  - `storage/`: `sqliteStore.ts`
  - `sync/`: `cloudSyncService.ts`, `cloudRetentionService.ts`, `accountDeletionService.ts`
  - `backup/`: `backupCrypto.ts`, `backupService.ts`, `googleDriveAuth.ts`, `googleDriveDestination.ts`, `localFileDestination.ts`
  - `platform/`: `devicePlatform.ts`, `externalBrowser.ts`, `platformConfigService.ts`
  - `voice/`: `voiceProviders.ts` + `src/services/voiceService.ts`
  - Core repositories/services: `apiClient.ts`, `appUpdateService.ts`, `authRepository.ts`, `chatRepository.ts`, `customInstructionsService.ts`, `fileProcessor.ts`, `firebaseClient.ts`, `imageGenService.ts`, `localAccountStore.ts`, `mediaStore.ts`, `memoryService.ts`, `nativeGoogleAuth.ts`, `quotaManager.ts`, `secureKeyStorage.ts`, `storageBudgetService.ts`, `userDataRepository.ts`.
- `server/`: Express routes and services (`ads`, `auth`, `config`, `gemini`, `image`, `notifications`, `providers/universalProxy.ts`, `quota`, `reliability`, `security/ssrfGuard.ts`, `storage`, `uploads`).
- `android/app/src/main/java/com/ayanitqantech/jarvis/`: `MainActivity.java`, `SecureKeyStorePlugin.java`, `AppUpdatePlugin.java`, `MediaSaverPlugin.java`, `JarvisGoogleAuthPlugin.java`.
- `ios/App/App/`: Swift equivalents including `NativeSpeechPlugin.swift`, `GoogleDriveOAuthPlugin.swift`, `MediaSaverPlugin.swift`, `AppUpdatePlugin.swift`, `SecureKeyStorePlugin.swift`.

---

## 4. Existing AI & Chat Request Lifecycle `[VERIFIED]`

1. **Entry point:** `src/services/chatRepository.ts` delegates completion requests to `executeNeuralRequest()` in `src/services/neural/neuralController.ts`.
2. **Strict Mode Isolation:** `neuralController.ts` (lines 79–88, 209–250) resolves `aiExecutionMode` as either `"managed"` or `"personal"` (BYOK). These two pools **never** mix or fall back across each other.
3. **Media Hydration:** `hydrateThreadMessagesMedia()` loads local image context for multi-turn image editing / vision follow-ups.
4. **Rule-Based Classification:** `classifyRequest()` in `src/services/neural/requestClassifier.ts` inspects the prompt (English + Bengali regexes), attachments, reasoning flag, and thread image state to produce a `RequestClassification` with:
   - `type`: `"chat" | "vision_analysis" | "image_generation" | "image_editing" | "document_analysis" | "device_action_request"` (`src/types/jarvis.ts:388`)
   - `requiredCapability`: `"text_chat" | "reasoning" | "vision" | "image_generation" | "document_analysis" | "tts" | "stt" | "video" | "embeddings"` (`src/types/jarvis.ts:375`)
   - `requiresPermissionGate`: boolean (blocks shell/ADB/root/factory reset/silent telephony/key export prompts cleanly with `providerId: "local_gate"`).
5. **Memory & Privacy Filtering:**
   - `searchMemories(uid, promptText, maxRetrievedMemories)` in `src/services/memoryService.ts` retrieves relevant local memories (with secret/PII exclusion patterns via `containsSensitiveSecretOrPii()`).
   - `buildPrivacyFilteredPayload()` in `src/services/neural/privacyFilter.ts` strips UIDs, secrets, and PII and minimizes outbound context, returning an `OutboundDisclosureSummary`.
6. **Provider Execution:**
   - Managed path: `executeManagedTextCapability()` / `executeManagedImageCapability()` in `src/services/managed/managedAiService.ts` (routes either to Cloudflare Worker via `authMode: "worker"` or configured key slots).
   - Personal BYOK path: `executeUniversalTextCapability()` in `src/services/providers/universalProviderService.ts` using `smartProviderFetch()` in `src/services/providers/universalHttp.ts` and the 6 protocol adapters under `src/services/providers/adapters/`.
7. **Trace Logging:** `appendTrace()` keeps up to 30 `NeuralExecutionTrace` records per `uid` in memory (`tracesByUid`).

---

## 5. Existing Storage, Networking, Voice & Android Integrations

### Storage & Persistence `[VERIFIED]`
- **Local Durable Store:** `src/services/storage/sqliteStore.ts` wraps `@capacitor-community/sqlite` on native devices with automatic fallback to IndexedDB (`jarvis_sqlite_web_fallback_v1`) and in-memory maps on web.
  - **Key Schema Asset:** The `messages` table **already includes a `meta_json TEXT` column** (`sqliteStore.ts:59`), making it ideal for storing structured Agent execution payloads locally without breaking cloud sync.
- **Cloud Firestore Schema (`firestore.rules:89–106`):**
  - `isValidMessage()` strictly enforces `data.keys().hasOnly(['id', 'ownerId', 'threadId', 'role', 'content', 'timestampLabel', 'createdAt'])`, `content.size() <= 16000`, and `allow update: if false;`.
  - **Critical Integration Constraint:** Adding new fields directly to Firestore message documents (e.g., `agentResult`, `sources`) **will be rejected by Firestore rules** unless rules, `firebase-blueprint.json`, and emulator tests are updated together.
- **Secrets:** `src/services/secureKeyStorage.ts` delegates to `SecureKeyStorePlugin.java` (Android Keystore) on Android, `SecureKeyStorePlugin.swift` (Keychain) on iOS, and session memory on web.

### Networking `[VERIFIED]`
- `src/services/apiClient.ts` handles Firebase ID token Bearer injection and 401 refresh retries for backend routes (`/api/*`).
- `src/services/providers/universalHttp.ts` provides `withTimeoutSignal()`, `smartProviderFetch()`, `consumeSseStream()`, and standardized error mapping (`ProviderRequestError`).
- `server/security/ssrfGuard.ts` implements DNS-aware SSRF protection (blocking loopback, RFC1918, link-local/metadata, CGNAT, reserved ranges) — backend-only (`node:dns/promises`, `node:net`).
- `src/services/platform/externalBrowser.ts` validates external URLs (`validateExternalNavigationUrl`, HTTPS-only by default, rejects embedded credentials) and opens them safely with `noopener noreferrer` across Android WebView, iOS WKWebView, and web browsers.
- `src/components/MarkdownMessage.tsx` exports `sanitizeMarkdownUrl()` allowing only `http:`, `https:`, `mailto:`, `tel:`, plus KaTeX math (`remark-math` + `rehype-katex`), GFM tables, and syntax-highlighted code blocks.

### Voice `[VERIFIED]`
- `src/services/voiceService.ts` declares a Capacitor plugin bridge `NativeSpeech` (`registerPlugin("NativeSpeech")`) with Web Speech API fallback and universal STT/TTS provider delegation (`src/services/voice/voiceProviders.ts`).
- `[LIMITATION]` **Missing Android `NativeSpeechPlugin.java`:** `ios/App/App/NativeSpeechPlugin.swift` exists, but `android/app/src/main/java/com/ayanitqantech/jarvis/` contains only `MainActivity.java`, `SecureKeyStorePlugin.java`, `AppUpdatePlugin.java`, `MediaSaverPlugin.java`, and `JarvisGoogleAuthPlugin.java`. Android voice currently falls back to WebView Speech APIs / configured cloud STT/TTS providers.

### Android Configuration `[VERIFIED]`
- `capacitor.config.ts`: `appId: "com.ayanitqantech.jarvis"`, `androidScheme: "https"`, `allowMixedContent: false`, `webContentsDebuggingEnabled: false`.
- `android/app/src/main/AndroidManifest.xml`:
  - `android:usesCleartextTraffic="false"` (blocks insecure HTTP natively).
  - Declared permissions: `INTERNET`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `POST_NOTIFICATIONS`, `REQUEST_INSTALL_PACKAGES`.
  - **Missing for optional GPS weather:** `ACCESS_COARSE_LOCATION` / `ACCESS_FINE_LOCATION` are **not** currently declared.
  - `android:screenOrientation="portrait"`, `android:windowSoftInputMode="adjustResize"`.
- `android/app/build.gradle`: `minifyEnabled false`, no `splits { abi { ... } }` configured, no R8/ProGuard shrinking enabled for release builds.

---

## 6. Reusable vs. Missing Components

### Reusable Existing Components `[VERIFIED]`
- `src/services/neural/neuralController.ts` (central chat orchestration, strict managed/BYOK isolation, trace buffer).
- `src/services/neural/requestClassifier.ts` (bilingual EN/BN intent patterns, permission gate precedent).
- `src/services/neural/privacyFilter.ts` (PII/secret redaction & outbound disclosure tracking).
- `src/services/providers/universalHttp.ts` (`withTimeoutSignal`, error classification).
- `src/services/platform/externalBrowser.ts` (`validateExternalNavigationUrl`, `openExternalUrl`).
- `src/components/MarkdownMessage.tsx` (`sanitizeMarkdownUrl`, KaTeX math rendering, code blocks, GFM tables).
- `src/services/storage/sqliteStore.ts` (`messages.meta_json`, IndexedDB fallback, `kv_settings` for agent caches/settings).
- `src/services/memoryService.ts` (`containsSensitiveSecretOrPii()`).

### Missing Components for the Agent Ecosystem
- Typed Agent contract (`AgentDefinition`, `AgentExecutionContext`, `AgentResult`, `AgentError`).
- Centralized `AgentRegistry` (registration, discovery, schema lookup, status).
- `AgentOrchestrator` (deterministic routing + optional LLM tool-selection bridge, validation, timeout/abort, retry, result formatting, future multi-step pipeline hook).
- Safe local expression parser (no `eval()` / `Function()`).
- Local clock/timer/stopwatch controller (Android-lifecycle-safe, no unnecessary background service).
- Local unit conversion engine with canonical base units and precision handling.
- Open-Meteo Weather client + geocoding + TTL cache + attribution helper + optional location adapter.
- Public Web Search adapter interface + concrete zero-key provider adapters + untrusted-content sanitizer / prompt-injection fence.
- Structured Agent Result card renderers inside `ChatWorkspace.tsx` (with safe Markdown fallback for Firestore sync).

---

## 7. Key Integration Risks & Limitations

1. **Firestore message schema rigidity** (`firestore.rules:89–106`): Storing extra fields on Firestore message documents breaks writes. Must serialize readable Markdown to `content` and keep structured `agentResult` payloads in local `sqliteStore` `meta_json` (unless a future approved rules migration changes `isValidMessage`).
2. **No Git repository in this workspace** (`[LIMITATION]`): Feature-branch discipline must be executed locally on the developer's machine.
3. **Browser/WebView CORS restrictions for third-party search endpoints** (`[LIMITATION]`): Android WebView enforces CORS for `fetch()` from `https://localhost`. Direct calls work cleanly for CORS-enabled APIs (Open-Meteo, Wikimedia with `origin=*`), whereas DuckDuckGo/SearXNG instances frequently block CORS or require custom headers.
4. **Commercial-use restriction on Open-Meteo free tier** (`[VERIFIED]` via live web research; see `API_AND_PROVIDER_ANALYSIS.md`): Free Open-Meteo forbids ads, subscriptions, and commercial apps. Because JARVIS has an `upgrade` screen and `AdPlacementContainer` architecture for future monetization, legal compliance must be explicitly tracked before enabling ads or subscriptions in production.
5. **Dual-mode isolation & prompt injection**: External web search snippets are untrusted input and must **never** be mixed into system instructions or allowed to trigger privileged tool calls.
6. **Android `minSdk 24` compatibility**: Any added Capacitor or JS code must work on API 24+ (avoiding unpolyfilled newer WebView/Java APIs without guards).
7. **Unverified physical device behavior** (`[UNVERIFIED]`): Neither emulator nor physical Android devices are connected in this environment.
