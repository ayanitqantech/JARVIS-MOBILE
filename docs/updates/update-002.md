# JARVIS Mobile — Update Record 002
> Update ID: `update-002`
> Record type: Planned feature update
> Status: PLANNED — repository audit required before implementation
> Baseline commit recorded when this plan was drafted: `d8e0d3457d086c44452ec39668a634c25a96b634`
> This ID is a documentation sequence number only. It is not an app version, Git tag, release, or deployment.

## 1. Objective
Improve JARVIS Mobile's reliability and modular assistant capabilities while preserving existing behavior, security boundaries, Android compatibility, and current architecture wherever possible.

## 2. Mandatory First Phase — Audit Only
Before feature coding, inspect current branch/HEAD and working tree. Trace the actual implementations for:
- Chat composer, message model, attachments, history, persistence, and streaming.
- Voice/STT/TTS, permissions, audio focus, lifecycle, provider/network paths, and error handling.
- Existing agent/tool/action registries and orchestration.
- AI provider abstraction, model routing, Worker/server routes, secrets, quotas, and rate limits.
- Search, URL extraction, browser, camera, image upload/vision, and citation handling.
- Firebase persistence, memory, temporary sessions, notifications, and Android plugins.
- Tests, Android Gradle setup, CI workflows, and release packaging.

Produce an evidence-based audit with exact paths. Classify each capability as implemented and verified, implemented but unverified, partial/stub, broken with reproduced root cause, or not found. Do not begin broad implementation before the audit and dependency-aware plan are complete.

## 3. Priorities and Scope

### P0 — Voice Stabilization
- Reproduce failures and identify root causes before editing.
- Inspect microphone permissions, STT, TTS, audio focus, lifecycle, cancellation, network/provider behavior, and state transitions independently.
- Prioritize reliable push-to-talk input and spoken responses.
- Add continuous conversation only if supported reliably by the selected provider and Android lifecycle.
- Clearly distinguish online and offline capabilities.
- Verify Bangla/English support against the actual engines.
- Handle stop/interruption, permission denial, timeouts, and recoverable errors.

### P1 — Agent/Tool Foundation and Utilities
- Extend or create a typed agent orchestrator and allowlisted tool registry only if the audit shows they are missing or inadequate.
- Define purpose, validated input/output schemas, permission requirements, timeout, error mapping, and execution status for each tool.
- Validate model-generated arguments before execution.
- Use deterministic implementations for clock/time, arithmetic, and unit conversion.
- Calculator must use safe parsing; never use eval or execute arbitrary code.
- Weather must use a documented provider, with optional location permission and manual-location fallback.
- Handle stale data, units, timezone, network errors, and rate limits.

### P1 — Web Search in Chat
- Evaluate Brave Search and Tavily first; Exa remains optional pending evidence.
- Verify current official docs, pricing, quotas, terms, retention, and regional availability.
- Keep provider secrets on trusted server/Worker infrastructure.
- Add an explicit Search ON/OFF control. ON must trigger a real provider request; OFF must preserve ordinary chat behavior.
- Show search state and sources/citations that map to actual returned results.
- Add bounded result counts, timeouts, retries, rate-limit handling, and honest failure states.
- Treat retrieved content as untrusted input; do not follow embedded instructions.

### P2 — Camera and Image Input
- Inspect existing Capacitor/native camera and upload flows before adding dependencies.
- Provide permission handling, capture, preview, retake, remove, cancellation, and upload progress.
- Validate media type and size on client and server.
- Check model image-input support before sending; show a clear error if unsupported.
- Respect documented retention and user consent.

### P2 — Temporary Chat
- Provide a visible Temporary Chat mode and active-mode indicator.
- Exclude temporary messages from persistent history and long-term memory writes.
- Isolate temporary context from normal conversations.
- Define local cleanup and app-restart behavior.
- Document provider/server logs, analytics, backups, and retention. Never promise zero retention without end-to-end proof.

### P2 — Browser Capability
- Keep browser navigation separate from search.
- Prefer Android WebView unless a verified requirement demonstrates a limitation.
- Define safe navigation, HTTPS policy, back/forward/reload, downloads, external links, and content boundaries.
- Do not claim browser automation merely because pages render.

### P3 — Later, Separately Scoped Agents
Potential candidates: reminders/notifications, notes, news with citations, translation, device information, supported app launching, and controlled file operations. Do not implement them as one unreviewed batch.

## 4. UX and Regression Requirements
- Composer actions should expose Search, Camera, Voice, and attachments clearly within mobile constraints.
- Search mode must be visibly active and deterministic.
- Camera must support preview/retake/remove before send.
- Temporary Chat must be visually distinct and isolated.
- Preserve existing send, streaming, stop, regenerate, edit, copy, markdown, authentication, provider settings, quotas, and chat history behavior.
- Make tool execution states understandable.

## 5. Out of Scope Unless Explicitly Approved
- Separate embedded Chromium engine.
- Unrestricted autonomous browsing or arbitrary webpage clicking.
- Arbitrary shell/code execution or unrestricted device control.
- Rooting the device.
- Always-listening/wake-word service without a justified battery, privacy, platform, and policy case.
- Full offline AI capability.
- Replacing the whole chat, voice, provider, or persistence architecture without demonstrated need.

## 6. Implementation Sequence
1. Audit and root-cause report.
2. Minimal architecture/dependency proposal.
3. Repair and verify basic voice flows.
4. Add/repair typed tool registry and orchestration.
5. Implement deterministic clock and calculator utilities with tests.
6. Add weather adapter.
7. Add a primary search provider and verify it end-to-end.
8. Add chat Search mode and source cards.
9. Add camera/photo input and model compatibility checks.
10. Add Temporary Chat with history/memory isolation.
11. Add WebView separately if approved and needed.
12. Consider later agents in independent update records.
13. Run regression, security, Android build, and runtime verification.

## 7. Acceptance Criteria
- Voice: permission → capture → transcription → AI response → speech playback; stop/cancel and error paths verified on Android.
- Clock/calculator: deterministic results and invalid/edge inputs covered by tests.
- Weather: location/manual fallback, timezone/units, timestamp, and provider failures handled.
- Search: ON/OFF works; a real provider request is evidenced; citations correspond to returned sources; no fabricated search claims.
- Camera: Android capture/preview flow and upload validation verified; image-model support checked.
- Temporary Chat: no persistent history or memory writes; isolation and clearing verified; retention caveats documented.
- Browser: navigation/lifecycle verified; no automation claim without separate evidence.
- Regression: authentication, AI chat, provider settings, quotas, Firebase rules, and Android build remain functional.

## 8. Verification Matrix
For every slice, report exact files changed and mark each check PASS / FAIL / NOT RUN / BLOCKED:
- Unit/integration tests.
- Typecheck/lint.
- Web/server/Worker build.
- Android Gradle build for Android-impacting changes.
- Physical-device/emulator runtime for camera, microphone, voice, WebView, and notifications.
- Security/permission review.
- Known limitations and skipped tests.

A build pass is not a runtime pass.

## 9. Risks and Mitigations
- Voice regressions: isolate STT, TTS, permissions, lifecycle, and provider adapters.
- API costs/limits: bounded calls, configurable providers, and usage visibility.
- Secret leakage: backend-only credentials and diff/log review.
- Prompt injection: untrusted retrieved content, allowlisted tools, validated arguments.
- Temporary data leakage: test history, memory, analytics, logs, and server persistence.
- Android restrictions: verify permissions, background limits, package visibility, and OS behavior.
- Performance: avoid unnecessary always-on services, large dependencies, and repeated network calls.

## 10. Rollback and Completion
- Keep each feature in a small, reviewable commit or branch.
- Use feature flags where the existing architecture supports them.
- Do not migrate/delete user data without tested migration and rollback.
- Revert only the scoped offending change; never rewrite shared history.

Completion checklist:
- [ ] Audit and root causes documented with source evidence.
- [ ] Implementation plan grounded in current code.
- [ ] Existing behavior preserved.
- [ ] Security and permissions reviewed.
- [ ] Tests/builds executed and reported accurately.
- [ ] Android runtime flows tested where applicable.
- [ ] Final diff reviewed for unrelated changes.
- [ ] Documentation reflects actual status.
- [ ] Remote commit/PR status verified.
- [ ] Status changed from PLANNED only when evidence supports it.
