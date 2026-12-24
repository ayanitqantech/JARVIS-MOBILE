import type {
  RewardedAdSession,
  RewardedAdClientState,
  RewardTransactionRecord,
} from "../../types/platformMilestones";
import { apiFetch, parseApiErrorResponse } from "../apiClient";

export interface RewardedAdStatus {
  enabled: boolean;
  providerMode: "disabled" | "ssv_hmac" | "admob_ssv_contract" | "adsense_policy_blocked";
  rewardRequestsPerCompletion: number;
  maxRewardsPerDay: number;
  grantedToday: number;
  remainingToday: number;
  cooldownSeconds: number;
  policyNotice: string;
}

/**
 * Client-side Milestone 4 helper.
 * Never grants quota locally — every reward goes through server-issued session
 * nonces and server-side verification.
 */
export async function fetchRewardedAdStatus(): Promise<RewardedAdStatus | null> {
  const res = await apiFetch("/api/ads/reward/status", { method: "GET" });
  if (!res.ok) return null;
  return (await res.json()) as RewardedAdStatus;
}

export async function startRewardedAdSession(): Promise<{
  state: RewardedAdClientState;
  session?: Pick<RewardedAdSession, "sessionId" | "nonce" | "provider" | "rewardAmount" | "expiresAt">;
  error?: string;
}> {
  const res = await apiFetch("/api/ads/reward/session", { method: "POST" });
  if (!res.ok) {
    const err = await parseApiErrorResponse(res, "Rewarded ads are currently unavailable.");
    return {
      state: res.status === 503 ? "unavailable" : "failed",
      error: err.message,
    };
  }
  const data = (await res.json()) as {
    session: Pick<RewardedAdSession, "sessionId" | "nonce" | "provider" | "rewardAmount" | "expiresAt">;
  };
  return { state: "showing", session: data.session };
}

export async function submitRewardVerification(params: {
  sessionId: string;
  transactionId: string;
  signature: string;
}): Promise<{
  state: RewardedAdClientState;
  transaction?: RewardTransactionRecord;
  bonusBalanceToday?: number;
  error?: string;
}> {
  const res = await apiFetch("/api/ads/reward/verify", {
    method: "POST",
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await parseApiErrorResponse(res, "Reward verification failed.");
    return { state: "failed", error: err.message };
  }
  const data = (await res.json()) as {
    transaction: RewardTransactionRecord;
    bonusBalanceToday: number;
  };
  return {
    state: "rewarded",
    transaction: data.transaction,
    bonusBalanceToday: data.bonusBalanceToday,
  };
}

export async function fetchRewardHistory(limit = 50): Promise<RewardTransactionRecord[]> {
  const res = await apiFetch(`/api/ads/reward/history?limit=${encodeURIComponent(String(limit))}`, {
    method: "GET",
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { history?: RewardTransactionRecord[] };
  return Array.isArray(data.history) ? data.history : [];
}
