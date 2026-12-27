# JARVIS Mobile — Update 003

- **Record type:** Bug-fix implementation
- **Status:** IMPLEMENTED — VERIFICATION PENDING
- **Baseline commit:** `9d473cbb96ea33dc1ddc25416ec5a26678deaaa4`
- **Branch:** `fix/byok-gemini-default-routing`

## Goal

Repair Personal AI (BYOK) provider selection so an unconfigured default Gemini binding does not force Gemini API credentials when another Personal provider is already configured. Preserve strict separation from Managed AI.

## Verified current-state findings

- Chat and reasoning capability defaults point to the built-in `gemini` instance.
- Their default `allowFallback` is `false`.
- Personal AI mode selection only changes the saved execution mode; it does not select a configured provider.
- The legacy credential migration path handled Groq and OpenAI but omitted Gemini.
- The legacy secure-key mirror mapping also omitted Gemini.
- Managed AI credentials are held in a separate service/configuration path and must not be used by Personal BYOK.

## In scope

1. Migrate legacy Gemini API credentials into the canonical Universal Provider primary slot.
2. Restore legacy Gemini primary-slot mirroring for backward compatibility.
3. If the selected default provider requires a key and has no enabled key, route to an already-configured, capability-compatible Personal BYOK provider.
4. Keep normal provider-failure failover governed by existing user settings.
5. If no eligible Personal provider is configured, return an actionable configuration error without attempting the default Gemini endpoint.
6. Add regression tests for legacy Gemini migration, missing-default-key recovery, and no-key behavior.

## Out of scope

- Changing Managed AI provider configuration or credentials.
- Changing API pricing, quotas, provider model catalogs, or environment variables.
- Enabling fallback after authentication, quota, network, or server failures when the user has disabled it.
- Changing application version metadata or release tags.

## Acceptance criteria

- A legacy Gemini key is migrated to `uprov:gemini:primary` without exposing the secret.
- With Gemini unconfigured and Groq configured, a default Personal chat request uses Groq and never calls Gemini.
- With no Personal provider configured, the request fails before making an upstream provider request and gives a provider-neutral setup instruction.
- Explicit provider overrides remain strict.
- Managed AI credentials are never read by the Personal BYOK routing path.

## Verification plan and current status

- **NOT RUN:** `npm run lint` — no repository execution environment is exposed by the GitHub connector.
- **NOT RUN:** `node --import tsx --test tests/chatProviderRouting.test.ts`.
- **NOT RUN:** `npm run build:web`.
- **NOT RUN:** Android APK workflow. The existing workflow supports `workflow_dispatch`, but the connected GitHub actions tools expose run inspection/retry only, not workflow dispatch. The workflow now includes the BYOK regression test command before typecheck/build; manually dispatch it against this branch to verify the fix and APK.
- **PASS:** Latest branch comparison against main shows no divergence from base (ahead only); PR mergeability is checked separately.
- **NOT RUN:** Final runtime verification on a physical Android device.

## Risks and rollback

- Routing recovery is intentionally limited to a missing credential on the selected default provider; normal provider failures retain existing fallback policy.
- Rollback by reverting the scoped commits on this feature branch; do not rewrite shared history.

## Completion checklist

- [ ] Implementation reviewed
- [ ] Regression tests pass
- [ ] Typecheck passes
- [ ] Web build passes
- [ ] Android build status recorded
- [ ] Final diff reviewed
- [ ] Pull request created
