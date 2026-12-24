import type {
  AdEligibilityCheck,
  AdPlacementConfig,
  AdPlacementId,
  MobileAdProviderAdapter,
  UserAdPreferences,
} from "../../types/ads";

/**
 * Inactive advertising placement registry.
 * Preserves future placement locations while keeping delivery disabled by default.
 */
export const DEFAULT_AD_PLACEMENTS: Record<AdPlacementId, AdPlacementConfig> = {
  managed_ai_rewarded_slot: {
    id: "managed_ai_rewarded_slot",
    format: "rewarded",
    enabled: false,
    collapsedWhenDisabled: false,
    label: "Rewarded bonus quota slot",
    placeholderTitle: "Ad placement reserved",
    placeholderDescription:
      "Advertising is disabled in this build. Bonus quota rewards are unavailable until a server-verified mobile ad provider is configured.",
    futureProvider: "admob",
  },
  settings_banner_slot: {
    id: "settings_banner_slot",
    format: "banner",
    enabled: false,
    collapsedWhenDisabled: true,
    label: "Settings banner slot",
    placeholderTitle: "Sponsored slot unavailable",
    placeholderDescription: "Advertising is currently disabled.",
    futureProvider: "admob",
  },
  chat_footer_slot: {
    id: "chat_footer_slot",
    format: "banner",
    enabled: false,
    collapsedWhenDisabled: true,
    label: "Chat footer banner slot",
    placeholderTitle: "Sponsored slot unavailable",
    placeholderDescription: "Advertising is currently disabled.",
    futureProvider: "admob",
  },
};

export const DEFAULT_USER_AD_PREFERENCES: UserAdPreferences = {
  personalizedAdsAllowed: false,
  rewardedOptIn: false,
  updatedAt: null,
};

/**
 * Safe no-op provider active for the current development phase.
 * Never initializes SDKs, never performs network requests, and never grants rewards.
 */
export const NOOP_AD_PROVIDER: MobileAdProviderAdapter = {
  id: "none",
  isConfigured: false,
  isNativeSupported: false,
  async initialize() {
    return { ok: false, reason: "Advertising is disabled in this build." };
  },
  async showRewardedAd() {
    return {
      completed: false,
      provider: "none",
      reason: "Advertising is disabled in this build. No reward can be granted.",
    };
  },
  async showBanner() {
    return { ok: false, reason: "Advertising is disabled in this build." };
  },
  async hideBanner() {
    // No-op while no ad provider is configured.
  },
};

export function getActiveAdProvider(): MobileAdProviderAdapter {
  return NOOP_AD_PROVIDER;
}

export function getAdPlacementConfig(placementId: AdPlacementId): AdPlacementConfig {
  return DEFAULT_AD_PLACEMENTS[placementId];
}

export function shouldRenderAdPlaceholder(
  placementId: AdPlacementId,
  mode: "auto" | "placeholder" | "collapse" = "auto"
): boolean {
  const provider = getActiveAdProvider();
  if (provider.isConfigured) {
    return DEFAULT_AD_PLACEMENTS[placementId].enabled;
  }
  if (mode === "collapse") return false;
  if (mode === "placeholder") return true;
  return !DEFAULT_AD_PLACEMENTS[placementId].collapsedWhenDisabled;
}

export function getDisabledAdEligibility(): AdEligibilityCheck {
  return {
    eligible: false,
    reason: "Advertising is disabled in this build.",
    remainingToday: 0,
    cooldownRemainingSeconds: 0,
  };
}
