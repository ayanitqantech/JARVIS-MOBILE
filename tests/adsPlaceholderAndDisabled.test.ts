import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { CentralConfigStore } from "../server/config/configStore";
import { ServerQuotaService } from "../server/quota/quotaService";
import { RewardedAdService } from "../server/ads/rewardService";
import {
  DEFAULT_AD_PLACEMENTS,
  DEFAULT_USER_AD_PREFERENCES,
  NOOP_AD_PROVIDER,
  getActiveAdProvider,
  getDisabledAdEligibility,
  shouldRenderAdPlaceholder,
} from "../src/services/ads/adProvider";

describe("Advertising disabled-by-default strategy & placeholder preservation", () => {
  it("defaults central config to disabled mode and requires REWARDED_ADS_ENABLED=true", () => {
    const prevSecret = process.env.REWARD_SIGNING_SECRET;
    const prevFlag = process.env.REWARDED_ADS_ENABLED;
    try {
      delete process.env.REWARD_SIGNING_SECRET;
      delete process.env.REWARDED_ADS_ENABLED;

      const defaultStore = new CentralConfigStore();
      const cfg = defaultStore.getConfig();
      assert.equal(cfg.featureFlags.rewardedAdsEnabled, false);
      assert.equal(cfg.ads.enabled, false);
      assert.equal(cfg.ads.providerMode, "disabled");

      // Setting secret alone without explicit opt-in flag must still stay disabled.
      process.env.REWARD_SIGNING_SECRET = "test-secret-only-not-enabled";
      const secretOnlyStore = new CentralConfigStore();
      const cfg2 = secretOnlyStore.getConfig();
      assert.equal(cfg2.featureFlags.rewardedAdsEnabled, false);
      assert.equal(cfg2.ads.enabled, false);
      assert.equal(cfg2.ads.providerMode, "disabled");
    } finally {
      if (prevSecret === undefined) delete process.env.REWARD_SIGNING_SECRET;
      else process.env.REWARD_SIGNING_SECRET = prevSecret;
      if (prevFlag === undefined) delete process.env.REWARDED_ADS_ENABLED;
      else process.env.REWARDED_ADS_ENABLED = prevFlag;
    }
  });

  it("blocks enabling ads under disabled, adsense_policy_blocked, or unimplemented admob_ssv_contract", () => {
    const store = new CentralConfigStore();
    for (const mode of ["disabled", "adsense_policy_blocked", "admob_ssv_contract"] as const) {
      const res = store.applyAdminPatch(
        { featureFlags: { rewardedAdsEnabled: true }, ads: { enabled: true, providerMode: mode } },
        "owner-1"
      );
      assert.equal(res.ok, false, `Expected mode=${mode} to refuse enabled=true`);
    }

    // Switching from ssv_hmac into admob_ssv_contract must auto-disable ads.
    const enableTest = store.applyAdminPatch(
      { featureFlags: { rewardedAdsEnabled: true }, ads: { enabled: true, providerMode: "ssv_hmac" } },
      "owner-1"
    );
    assert.equal(enableTest.ok, true);
    const switchContract = store.applyAdminPatch(
      { ads: { providerMode: "admob_ssv_contract" } },
      "owner-1"
    );
    assert.equal(switchContract.ok, true);
    if (switchContract.ok) {
      assert.equal(switchContract.config.ads.enabled, false);
    }
  });

  it("never issues sessions or grants quota credits without live server-verified completion", async () => {
    const store = new CentralConfigStore();
    const quota = new ServerQuotaService(store);
    const rewards = new RewardedAdService({ configStore: store, quotaService: quota });

    const sesSync = rewards.issueSession("u-disabled");
    assert.equal(sesSync.ok, false);
    if (!sesSync.ok) assert.equal(sesSync.statusCode, 503);

    const sesAsync = await rewards.issueSessionAsync("u-disabled");
    assert.equal(sesAsync.ok, false);
    if (!sesAsync.ok) assert.equal(sesAsync.statusCode, 503);

    const verifyAttempt = await rewards.verifyAndGrantReward({
      uid: "u-disabled",
      sessionId: "adses_0123456789abcdef0123",
      transactionId: "tx_fake_placeholder_01",
      signature: "0".repeat(64),
    });
    assert.equal(verifyAttempt.ok, false);
    assert.equal(verifyAttempt.statusCode, 503);

    const status = await quota.getStatus("u-disabled", "user");
    assert.equal(status.dailyRewardBonus, 0);
  });

  it("keeps NOOP_AD_PROVIDER inactive, makes zero fetch calls, and collapses disabled banner slots", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error("Unexpected network request while ads are disabled");
    }) as typeof fetch;

    try {
      const provider = getActiveAdProvider();
      assert.equal(provider, NOOP_AD_PROVIDER);
      assert.equal(provider.id, "none");
      assert.equal(provider.isConfigured, false);
      assert.equal(provider.isNativeSupported, false);

      const initRes = await provider.initialize();
      assert.equal(initRes.ok, false);

      const showRes = await provider.showRewardedAd({
        placementId: "managed_ai_rewarded_slot",
        sessionId: "adses_0123456789abcdef0123",
        nonce: "nonce",
      });
      assert.equal(showRes.completed, false);
      assert.equal(showRes.transactionId, undefined);

      const bannerRes = await provider.showBanner("settings_banner_slot");
      assert.equal(bannerRes.ok, false);
      await provider.hideBanner("settings_banner_slot");

      assert.equal(fetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }

    for (const placement of Object.values(DEFAULT_AD_PLACEMENTS)) {
      assert.equal(placement.enabled, false);
    }
    assert.equal(DEFAULT_USER_AD_PREFERENCES.personalizedAdsAllowed, false);
    assert.equal(DEFAULT_USER_AD_PREFERENCES.rewardedOptIn, false);
    assert.equal(getDisabledAdEligibility().eligible, false);

    assert.equal(shouldRenderAdPlaceholder("managed_ai_rewarded_slot", "auto"), true);
    assert.equal(shouldRenderAdPlaceholder("managed_ai_rewarded_slot", "collapse"), false);
    assert.equal(shouldRenderAdPlaceholder("settings_banner_slot", "auto"), false);
    assert.equal(shouldRenderAdPlaceholder("chat_footer_slot", "auto"), false);
  });

  it("contains no AdSense/AdMob SDKs or ad network scripts in app entry files", () => {
    const repoRoot = process.cwd();
    const indexHtml = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
    const pkgJson = fs.readFileSync(path.join(repoRoot, "package.json"), "utf8");
    const manifest = fs.readFileSync(
      path.join(repoRoot, "android/app/src/main/AndroidManifest.xml"),
      "utf8"
    );
    const forbidden = /googlesyndication|doubleclick|adservice\.google|adsbygoogle|@capacitor-community\/admob|play-services-ads/i;

    assert.equal(forbidden.test(indexHtml), false);
    assert.equal(forbidden.test(pkgJson), false);
    assert.equal(forbidden.test(manifest), false);
  });
});
