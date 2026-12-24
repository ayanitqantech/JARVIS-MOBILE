# JARVIS Mobile — Advertising Implementation Plan

> **Decision (Current Development Phase):** No advertising network is implemented or activated. All ad delivery remains disabled by default, zero ad SDKs are installed, and no ad network requests are made. This document preserves the architecture and future integration plan while clearly separating what exists today from what is planned.

---

## 1. Current Architecture & Implementation Status

| Capability | Status | Location / Notes |
| --- | --- | --- |
| Default-disabled feature flag & kill switch (`featureFlags.rewardedAdsEnabled`, `ads.enabled`) | **Implemented** | `server/config/configStore.ts` — defaults to `enabled: false`, `providerMode: "disabled"`. |
| Reusable neutral ad placement container (`AdPlacementContainer`) | **Implemented** | `src/components/ads/AdPlacementContainer.tsx` — renders non-interactive placeholder or collapses cleanly (`null`) when disabled; zero fake ads, zero network calls. |
| Reserved rewarded-ad UI placement in Managed AI panel | **Implemented** | `src/components/settings/ManagedAiStatusPanel.tsx` (`managed_ai_rewarded_slot`, neutral placeholder). |
| No-op mobile ad provider (`NOOP_AD_PROVIDER`) | **Implemented** | `src/services/ads/adProvider.ts` — always returns `isConfigured: false`, performs no SDK init or network calls. |
| Server-side reward session, expiry, cooldown, daily cap & replay-protection service | **Implemented** | `server/ads/rewardService.ts`, `server/ads/routes.ts` — refuses session creation and verification in `disabled`, `adsense_policy_blocked`, and `admob_ssv_contract` modes. |
| HMAC-SHA256 verification adapter (`ssv_hmac`) | **Implemented (Contract / Test Adapter Only)** | `server/ads/rewardService.ts` — inactive unless **both** `REWARD_SIGNING_SECRET` and `REWARDED_ADS_ENABLED=true` are explicitly configured; not connected to any live ad network. |
| AdSense policy block & `admob_ssv_contract` rejection guards | **Implemented** | `server/config/configStore.ts`, `server/ads/rewardService.ts` — rejects enabling ads under `disabled`, `adsense_policy_blocked`, or `admob_ssv_contract`. |
| Mobile ad provider abstraction, placement config, user ad preferences, & AdMob SSV types | **Architecture only** | `src/types/ads.ts`, `src/services/ads/adProvider.ts` — inactive interfaces with no live SDK behind them. |
| Client API helper for future reward endpoints | **Architecture only** | `src/services/ads/rewardedAdService.ts` — does not trigger ad playback or grant local credits. |
| Native Google AdMob SDK integration (Capacitor Android/iOS) | **Not configured** | No AdMob plugin in `package.json`, no AdMob App ID in `AndroidManifest.xml` or `Info.plist`. |
| Google AdMob ECDSA SSV public-key verifier endpoint | **Planned** | Required before any real rewarded ad can grant bonus quota. |
| Single-transaction atomic reward claim + bonus quota credit (Firestore) | **Planned** | Current Firestore flow commits `reward_transactions` and `grantRewardBonusRequests` in two separate transactions; must be unified before production activation. |
| User privacy / consent management (UMP / CMP) & settings UI for `UserAdPreferences` | **Planned** | Required for GDPR/EEA/UK/CCPA compliance prior to enabling personalized or rewarded ads. |
| Banner / footer ad slots (`settings_banner_slot`, `chat_footer_slot`) | **Not configured** | Defined in `DEFAULT_AD_PLACEMENTS` with `collapsedWhenDisabled: true` so they render nothing (no empty gaps). |

No advertising SDKs (`@capacitor-community/admob`, Google Mobile Ads SDK, AdSense script tags, etc.) are installed or initialized.

---

## 2. Why AdSense WebView Advertising Is Not Being Used

- **Policy violation risk:** Google AdSense policies prohibit placing AdSense ad code inside native mobile WebViews (such as Capacitor's Android/iOS WebView) and strictly prohibit incentivized or rewarded clicks/views.
- **No cryptographic reward verification:** AdSense does not offer a Server-Side Verification (SSV) callback for rewarded video completions, making client-side reward claims trivially forgeable.
- **Poor mobile UX & account risk:** Serving WebView AdSense risks ad-account suspension and unexpected script/redirect behavior inside the app shell.
- **Guard preserved:** `adsense_policy_blocked` remains enforced in `server/config/configStore.ts` and `server/ads/rewardService.ts` so AdSense cannot accidentally be enabled as a reward provider.

---

## 3. Future AdMob Integration Architecture

When monetization is approved in a future milestone:

1. **Native SDK layer (Android & iOS only):** Install a maintained native bridge (e.g., `@capacitor-community/admob`) configured with platform-specific AdMob App IDs and `ad_unit` IDs. Web browsers will continue using `NOOP_AD_PROVIDER`.
2. **Provider adapter implementation:** Implement `MobileAdProviderAdapter` (`src/types/ads.ts`) for AdMob, returning it from `getActiveAdProvider()` only when:
   - running on native Android/iOS,
   - consent/UMP status allows ad requests,
   - remote central config enables ads (`featureFlags.rewardedAdsEnabled === true` and `ads.enabled === true`), and
   - AdMob App ID and Ad Unit IDs are configured for the target environment.
3. **Consent & preferences:** Integrate Google UMP (User Messaging Platform) and persist user opt-in choices (`UserAdPreferences`) before initializing the SDK.
4. **Placement containers:** `AdPlacementContainer` switches from neutral placeholder / collapsed mode to native slot coordination only when `provider.isConfigured && placement.enabled`.
5. **Test IDs first:** Use Google's official AdMob test App ID and test Ad Unit IDs throughout development and QA.

---

## 4. Rewarded Ad Flow (Future Live Flow)

```text
1. Client checks eligibility: GET /api/ads/reward/status
   └─ Must return enabled: true, remainingToday > 0, cooldown elapsed.
2. Client requests server nonce: POST /api/ads/reward/session
   └─ Server creates short-lived RewardedAdSession { sessionId, uid, nonce, rewardAmount, expiresAt }.
3. Native AdMob SDK loads and displays rewarded ad with SSV custom data:
   └─ user_id = uid
   └─ custom_data = JSON({ sessionId, nonce })  (server-validated, never trusted blindly)
4. User finishes watching the ad.
   └─ Client shows "verifying" state — NEVER grants local quota credits.
5. Google AdMob servers send an HTTPS GET SSV callback directly to the backend:
   └─ /api/ads/reward/ssv/admob?ad_network=...&ad_unit=...&custom_data=...&transaction_id=...&signature=...&key_id=...
6. Backend verifies Google ECDSA signature, checks key_id, timestamp, nonce, expiry, replay, daily cap, and cooldown.
7. Backend atomically marks the session verified, locks transaction_id, and credits bonus AI quota in ONE transaction.
8. Client polls or receives updated status from GET /api/quota/status and GET /api/ads/reward/history.
```

---

## 5. Server-Side Verification (SSV) Requirements

- **Signature algorithm:** Google AdMob SSV uses **ECDSA (SHA-256)** signatures verified against Google's rotating public verifier keys (`https://www.gstatic.com/admob/reward/verifier-keys.json`).
- **Key caching & rotation:** Fetch and cache keys by `key_id` with bounded TTL and refresh once on unknown `key_id` (fail closed if fetch fails or `key_id` remains unknown).
- **Exact signed message:** Verify the raw query string bytes up to (and excluding) `&signature=`, following Google's published AdMob SSV specification.
- **Required fields (`AdMobSsvVerificationContract` in `src/types/ads.ts`):** `ad_network`, `ad_unit`, `custom_data`, `reward_amount`, `reward_item`, `timestamp`, `transaction_id`, `user_id`, `signature`, `key_id`.
- **Server-authoritative reward amount:** Always compute the credited quota amount from central server configuration (`ads.rewardRequestsPerCompletion`) — do not blindly trust client-supplied or arbitrary amounts.
- **Ad unit allowlist:** Reject callbacks whose `ad_unit` does not match the configured rewarded Ad Unit ID for the environment.
- **Current status:** `ssv_hmac` exists strictly as an internal HMAC-SHA256 verification contract/test adapter. Live AdMob ECDSA SSV is **not yet implemented**.

---

## 6. Security & Anti-Fraud Requirements

- **No client-side credit:** Placeholder views, clicks, ad-closed events, or client HTTP payloads must never increment AI quota.
- **Global kill switches:** Both `featureFlags.rewardedAdsEnabled` and `ads.enabled` must be `true`, and `providerMode` must match a live implemented verifier. Disabling either immediately halts session issuance and reward verification.
- **Strict UID isolation:** Sessions bind to `req.authUser.uid`; anonymous/guest policy and cross-account session reuse must be rejected.
- **Replay protection:** Lock `transaction_id` uniquely on the server (`reward_transactions/{transactionId}` in Firestore) so duplicate callbacks or replays return conflict/no-op and never double-credit.
- **Atomic claim + credit:** Before activating rewarded ads with Firestore, combine session transition, `transaction_id` lock, history write, and bonus quota increment into a **single Firestore transaction** so a mid-flight failure cannot burn a reward without crediting quota.
- **Rate limits & caps:** Enforce max active sessions per user (currently `3`), cooldown seconds between rewards, and UTC daily reward caps (`maxRewardsPerDay`).
- **History retention:** Prune duplicate/invalid rejection records so abusive replay traffic cannot trigger unbounded Firestore writes or storage costs.
- **Secret handling:** Never commit AdMob production IDs, signing secrets, or service-account credentials. Store server secrets only in server environment variables or platform secret managers.

---

## 7. Firebase & Cloudflare Backend Requirements

### Firebase
- **Firestore (production persistence):**
  - Requires `STORAGE_BACKEND=firestore` with server-side IAM / Application Default Credentials.
  - Deploy `firestore.rules` (default-deny; client cannot write `reward_sessions`, `reward_transactions`, `reward_history`, or quota docs).
  - Unify reward claim + quota bonus credit into one Firestore transaction.
  - Ensure `issueSessionAsync` checks active-session count, daily cap, and cooldown transactionally.
  - Wire `platformServices.configStore` and `platformServices.quotaService` into all AI routes (including `/api/providers/proxy`) so bonus quota is enforced consistently against Firestore.
- **Firebase Hosting / Functions / Cloud Run:** Must expose a public HTTPS endpoint for Google's SSV callback (not blocked by Bearer auth middleware, authenticated strictly by Google's ECDSA signature).

### Cloudflare Worker (`workers/jarvis-managed-ai/`)
- Enable and deploy the SQLite-backed Durable Object (`QUOTA_LEDGER_DO` + `[[migrations]]` in `wrangler.toml`) if the Worker needs strongly consistent quota enforcement across edge isolates.
- Keep Worker ad logic minimal: ad session/SSV verification belongs on the Firestore-backed backend rather than stateless edge isolates.

---

## 8. Free-Tier & Potential Billing Considerations

- **Current phase cost:** **$0** — no ad SDKs, no extra external dependencies, no billing upgrades required.
- **Firebase Spark (free) vs. Blaze (pay-as-you-go):**
  - Local development and unit tests run on Spark/in-memory defaults.
  - Server-side Firestore access from external hosts or Cloud Functions / outbound calls (such as fetching Google AdMob public verifier keys from a Cloud Function) typically requires the **Blaze plan** (still includes free monthly quotas, with billing enabled above limits).
- **Cloudflare Workers:** Free tier handles lightweight proxying; Durable Objects include a free SQLite allowance on current plans, though usage limits apply.
- **Google AdMob:** Creating an AdMob account is free; revenue sharing is standard. Production serving requires app store verification (`app-ads.txt` on developer domain) and compliance with Google Play / App Store ad policies.
- **Play Console / App Store fees:** Developer accounts carry their own platform registration fees when distributing native builds.

---

## 9. Required Implementation Milestones

1. **Milestone A — Placeholder Preservation (Current Phase):** Completed. All ads disabled by default, neutral `AdPlacementContainer`, `NOOP_AD_PROVIDER`, server guards blocking unimplemented modes, and this plan documented.
2. **Milestone B — Backend Atomicity & Readiness Fixes:** Unify Firestore reward claim + bonus credit transaction, make `issueSessionAsync` transactional, bound duplicate-rejection history writes, wire `platformServices` into all AI routers, and replace `"start": "node server.ts"` with a Node-compatible start script.
3. **Milestone C — AdMob ECDSA SSV Verifier:** Implement Google verifier-key caching, ECDSA signature verification, raw-query verification endpoint, and `ad_unit` allowlist; add unit and negative-security tests.
4. **Milestone D — Native Capacitor AdMob Integration:** Install native plugin on Android/iOS only, configure official **test** App ID / Ad Unit IDs, implement `MobileAdProviderAdapter`, and preserve `NOOP_AD_PROVIDER` for web.
5. **Milestone E — Consent & User Preferences (UMP / CMP):** Implement Google UMP consent flow, expose `UserAdPreferences` in Settings, and honor non-personalized ad choices.
6. **Milestone F — Staging Verification & Gradual Rollout:** Test end-to-end in Firebase emulators and Android/iOS test devices using AdMob test ads, verify `app-ads.txt`, then enable behind remote kill switch with conservative daily caps.

---

## 10. Testing & Release Checklist

- [ ] Default configuration has `featureFlags.rewardedAdsEnabled === false`, `ads.enabled === false`, and `providerMode === "disabled"`.
- [ ] Zero ad SDK dependencies or external ad script tags exist in `package.json`, `index.html`, or native manifests (until Milestone D).
- [ ] Zero outbound network requests are made to ad networks while disabled.
- [ ] Placeholder UI renders cleanly in light and dark themes with no fake ads, no broken layouts, and no empty gaps for collapsed banner slots.
- [ ] Clicking or viewing placeholder content never grants rewards or calls `/api/ads/reward/verify`.
- [ ] Admin config rejects enabling ads under `disabled`, `adsense_policy_blocked`, or unimplemented `admob_ssv_contract`.
- [ ] *(Before Milestone F release)* AdMob ECDSA SSV verifier passes tests for valid signature, tampered payload, wrong `key_id`, expired session, wrong `uid`, wrong `ad_unit`, duplicate `transaction_id`, daily cap, cooldown, and concurrent requests.
- [ ] *(Before Milestone F release)* Firestore emulator tests confirm client rules deny all direct writes to reward/quota collections and single-transaction atomicity holds under fault injection.
- [ ] *(Before Milestone F release)* Native Android/iOS QA verified with Google test ads, UMP consent flow, and instant kill-switch disablement.
- [ ] *(Before Milestone F release)* Privacy policy, Play Data Safety / App Store nutrition labels, and `app-ads.txt` updated to match live ad collection disclosures.
