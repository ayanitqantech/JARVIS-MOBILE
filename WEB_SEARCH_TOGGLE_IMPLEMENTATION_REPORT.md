# JARVIS Mobile — Web Search Toggle Button Implementation Report

- **Patch artifact:** `JARVIS_WEB_SEARCH_TOGGLE.patch`
- **Patch size:** `24,695` bytes (`681` lines)
- **Patch SHA-256:** `b8a2879349ca2ac8a4b97a2449961c7999e95d718f2eba5d8a46388c22f5a7c4`
- **Round-trip verification:** `git apply --check` + `git apply` passed — **6/6 files matched SHA-256 exactly**

## Minimal Integration Plan Used

1. Add optional per-message `forceWebSearch?: boolean` through `NeuralExecuteInput` → `requestChatCompletion` → `App.tsx` → `ChatWorkspace`.
2. Unify manual toggle and automatic `detectWebSearchIntent()` resolution inside `neuralController.ts` into a single `resolvedSearchQuery` so `getDefaultAgentOrchestrator().execute()` runs **at most once** per message, strictly after `local_gate` and explicit `agentRequest`.
3. Add a compact, mobile-friendly **Search** toggle button (`Globe` icon) beside the existing **Reasoning** button in `ChatWorkspace.tsx` using matching design tokens, `aria-pressed` / `aria-label` accessibility, automatic one-shot reset after submission (and when attachments are added), and a `"Search the web..."` placeholder cue while active.
4. Keep Firestore schema, `firestore.rules`, provider adapters, and all Phase 1–3 patches completely untouched.

## Changed Files (6 Total)

| File | Status | Lines | SHA-256 | Summary |
| --- | --- | ---: | --- | --- |
| `src/services/neural/types.ts` | Modified | 116 | `345959227ec44fd43336a50c840c9d386c5c3a0f1240f1e21c0c3d629497a297` | Adds optional `forceWebSearch?: boolean` to `NeuralExecuteInput` |
| `src/services/neural/neuralController.ts` | Modified | 937 | `d909aa07d74cbd67d590f5bca58fa9d917818688276bf7ded0e6a0ebb08f943e` | Adds `normalizeManualWebSearchQuery()`, destructures `forceWebSearch = false`, and deduplicates manual + auto search into a single Orchestrator execution |
| `src/services/chatRepository.ts` | Modified | 463 | `928d40e5e00f551f6669320e8e0422facf4597f7d029128af5383be4105598c3` | Forwards optional `forceWebSearch` to `executeNeuralRequest()` |
| `src/App.tsx` | Modified | 1922 | `55f2a1d37bdd4b18e92b4e42274c71551f99424834e71f18a7f3f46dd13065b0` | Threads `forceWebSearch` into `turnOptionsByUserMsgIdRef`, `requestAssistantReply`, and `handleSendMessage`; clears `agentStatus` immediately in `handleStopGeneration` |
| `src/components/ChatWorkspace.tsx` | Modified | 1365 | `de4b65a984c4cf2e2552c20f8979c7145c56bdfcab23a3a85b067b8ea6bf83fc` | Adds accessible one-shot `Search` toggle (`Globe` icon, `aria-pressed`, auto-reset on submit and attachment add, `"Search the web..."` placeholder) |
| `tests/webSearchToggle.test.ts` | New | 388 | `2a88f89d1190f433ac96ce3d06961e84b5f1f227f7e443c8cde17ac72fb81368` | 6 integration tests covering toggle OFF, toggle ON on bare questions, single-execution deduplication, `local_gate`/empty/failure/abort, Managed AI isolation, local persistence, and UI/Firestore checks |

## Verification Results

- **Full non-emulator test suite:** `257/257` passed (`46` suites, `0` failed, `0` skipped) via `node --import tsx --test --test-force-exit` (including `6/6` new tests in `tests/webSearchToggle.test.ts`).
- **Type Check (`npm run lint` / `tsc --noEmit`):** PASS (0 errors).
- **Production Build (`compile_applet`):** PASS.
- **`dist/` Hygiene:** Zero `.patch`, `*REPORT*`, or `*AUDIT*` files under `dist/`.
- **Prior Patches (Unchanged):**
  - `JARVIS_PHASE_1.patch`: `d458ba80cd4119fa87bba7c2dbd798651402d30f1bce21044e1111b67134cf81`
  - `JARVIS_PHASE_2.patch`: `e54e456cd3601fd4662de5cabdf676651da6bd4544350388e9673b6b5ffa903d`
  - `JARVIS_PHASE_3.patch`: `094bc1c5cc58c4bad4b215bb4b2040cef2755a6742de8a2de8e66107dc5446b0`
  - `JARVIS_WEB_SEARCH_INTEGRATION.patch`: `b2281cf1524182b52560459e41483eebf2f902b76fb3ccc7cd4e612c3fe3348b`
- **No GitHub operations** and **no APK/AAB build** performed.
