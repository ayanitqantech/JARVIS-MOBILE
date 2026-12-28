# Phase 3 Functional Verification

## Status key

- **Implemented:** code path exists in the current tree.
- **Integrated:** a production call path reaches it.
- **Tested:** named local tests passed.
- **Runtime verified:** directly exercised at runtime in this environment.
- **Not verified:** evidence is insufficient or environment is unavailable.

## Updater

| Capability | Status | Evidence |
|---|---|---|
| Signed manifest verification | Implemented; integrated; unit tested | `src/services/appUpdateService.ts:300-402,666-773`; `AppUpdatePlugin.java:286-329`; update/security tests passed in focused runs. No production signed release was fetched. |
| APK integrity and metadata | Implemented; integrated; source reviewed | Native plugin checks SHA-256, size, package and version. Android execution not available. |
| Certificate match | Implemented with fail-open missing-digest case | Finding P3-S-01 in security report. |
| Opt-in/cooldown | Implemented; integration source inspected | `shouldAutoCheckForUpdate` checks saved opt-in and six-hour cooldown. UI/device timing not exercised. |
| Install consent | Implemented in separate native install flow | No install was initiated. |
| Release workflow | Source reviewed; not executed | Workflow has write permission and can publish on tags or opted-in dispatch; no workflow was triggered. |

## Providers and agents

Provider abstraction is present in the provider registry/service and adapters. The neural controller routes normal requests through the provider layer while local deterministic intents run after `local_gate`. The default orchestrator lazily registers web search and all three local agents. Tests `phase2IntegrationAndLocalAgents`, `webSearchIntegration`, `webSearchAgent`, `agentCoreAndRegistry`, and provider suites passed where run in the aggregate; no live provider service was contacted. Provider switching, quota/failover, and credential-redaction behavior are not asserted as live verified.

Local calculator, clock and unit converter have deterministic implementations and bounded schemas. Direct calculator probes confirmed exponent associativity, unary minus, divide-by-zero rejection and malformed-operator rejection. The local-agent suite passed 7/7. Clock/timezone and conversion implementation were source inspected and covered by local tests, but no Android locale/device matrix was run.

## Search and untrusted content

Search adapter interfaces and registry are integrated through `net.web_search`; `local_gate` precedes web-search routing. Source content is identified as untrusted and fenced before model synthesis. Search integration passed 7/7 and search-agent tests passed 14/14. Live search availability, provider credentials, redirect behavior and real-world prompt-injection resistance remain unverified.

## Memory and persistence

Memory create/update enforces bounded content, UID matching, expiration, deduplication, item/byte limits and regex-based secret/PII rejection. Memory paths are integrated with the neural controller. Tests within the aggregate run exercise memory and persistence, but full-suite status is 285/289. Local storage and persistent Android mirroring exist; actual device backup/restore and multi-user device behavior were not exercised.

## Voice

`src/services/voiceService.ts` declares a Capacitor `NativeSpeech` interface and uses browser Web Speech APIs; the Android Java plugin tree contains no `NativeSpeechPlugin.java`. Therefore native Android speech recognition through that declared bridge is **not established**. No claim is made that it is available on Android WebView. The Android manifest requests `RECORD_AUDIO`; no device microphone test was run. TTS/STT provider paths are implemented but not live validated here.

## Android integration and security

Manifest requests internet, microphone, notifications and package-install permission; cleartext traffic is disabled. Native plugins include update, Google auth, media save and secure key store. Source inspection does not substitute for device validation of runtime permissions, URI/file handling, lifecycle, or authentication. Backup is enabled with limited exclusions (P3-S-02).

## Built-in knowledge and performance

Both current manifest copies exactly match the pinned SHA-256. Corruption/tamper tests passed 8/8. Production web build completed and reported a 2,326.90 kB minified main JS chunk (657.78 kB gzip), above Vite’s 500 kB warning threshold. This is a measured performance risk, not a runtime responsiveness measurement.

## Overall

Core source integrations are present and several focused suites pass. Android compatibility, live providers, physical voice behavior, OS backup behavior, and release artifact validation remain unverified.
