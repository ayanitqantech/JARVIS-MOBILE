/**
 * Future advertising architecture contracts for JARVIS Mobile.
 *
 * STATUS: Architecture only — unconfigured and inactive.
 * No advertising SDK (AdMob, AdSense, or any third-party network) is installed,
 * initialized, or invoked in the current build.
 */

export type AdPlacementId =
  | "managed_ai_rewarded_slot"
  | "settings_banner_slot"
  | "chat_footer_slot";

export type AdFormat = "rewarded" | "banner" | "interstitial" | "native";

export type AdProviderId =
  | "none"
  | "admob"
  | "ssv_hmac"
  | "admob_ssv_contract"
  | "adsense_policy_blocked";

export interface AdPlacementConfig {
  readonly id: AdPlacementId;
  readonly format: AdFormat;
  /** Always false until a verified mobile ad provider is integrated and approved. */
  readonly enabled: boolean;
  /** When true, renders nothing (no empty gap) while no provider is configured. */
  readonly collapsedWhenDisabled: boolean;
  readonly label: string;
  readonly placeholderTitle: string;
  readonly placeholderDescription: string;
  readonly futureProvider: "admob";
}

export interface UserAdPreferences {
  /** Whether the user consents to personalized ads (future UMP/CMP flow). */
  personalizedAdsAllowed: boolean;
  /** Whether the user opts in to future rewarded ad prompts. */
  rewardedOptIn: boolean;
  updatedAt: string | null;
}

export interface AdEligibilityCheck {
  eligible: boolean;
  reason: string;
  remainingToday: number;
  cooldownRemainingSeconds: number;
}

export interface AdShowResult {
  completed: boolean;
  provider: AdProviderId;
  transactionId?: string;
  reason?: string;
}

/**
 * Provider-neutral abstraction for a future native mobile advertising SDK
 * (e.g., Google AdMob via Capacitor on Android/iOS).
 * No live implementation exists in the current build.
 */
export interface MobileAdProviderAdapter {
  readonly id: AdProviderId;
  readonly isConfigured: boolean;
  readonly isNativeSupported: boolean;
  initialize(): Promise<{ ok: boolean; reason?: string }>;
  showRewardedAd(params: {
    placementId: AdPlacementId;
    sessionId: string;
    nonce: string;
  }): Promise<AdShowResult>;
  showBanner(placementId: AdPlacementId): Promise<{ ok: boolean; reason?: string }>;
  hideBanner(placementId: AdPlacementId): Promise<void>;
}

/**
 * Placeholder configuration contract for a future native AdMob integration.
 * Do not populate real Ad Unit IDs or invoke AdMob until approved milestones are met.
 */
export interface AdMobIntegrationConfigContract {
  readonly appId: string;
  readonly rewardedUnitId: string;
  readonly bannerUnitId: string;
  readonly ssvCallbackUrl: string;
  readonly testMode: boolean;
}

/**
 * Contract describing the query parameters sent by Google AdMob Rewarded SSV
 * callbacks (ECDSA-signed). Not yet implemented on the backend.
 */
export interface AdMobSsvVerificationContract {
  readonly ad_network: string;
  readonly ad_unit: string;
  readonly custom_data?: string;
  readonly reward_amount: number;
  readonly reward_item: string;
  readonly timestamp: string;
  readonly transaction_id: string;
  readonly user_id?: string;
  readonly signature: string;
  readonly key_id: string;
}
