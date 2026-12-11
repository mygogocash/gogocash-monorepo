import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

import { isDailyBonusPlayable } from "./dailyBonusSession";
import { createRewardedAdsApi } from "./rewardedAdsApi";

type RewardedAdsAllowance = {
  /** What one daily-bonus ad pays, as the server sends it. */
  pointsPerAd: number;
  /** How many ads a member may watch per Bangkok day. */
  dailyCap: number;
};

/**
 * What one rewarded ad pays and how many a day, as the server says, for the
 * signed-in member. Null while it loads, for a guest, when ads are off server
 * side (404), after any failed read (even one that follows a good read, so a
 * switched-off ad is not described from old numbers), or from a server that
 * does not send the amount: the caller then says nothing rather than a number
 * of its own.
 *
 * Mount it only inside `RewardedAdsSurface`, or in the web build's Watch ads
 * card that points to the app stores (web option A, 11 Dec 2026), which plays
 * nothing. It only reads the status: the play flow and its funnel events stay
 * in `useRewardedAdPlay`, so opening a sheet never counts as the Watch ads card
 * being shown.
 */
export function useRewardedAdsAllowance(): RewardedAdsAllowance | null {
  const session = useMobileSessionSnapshot();
  const identity = useMemo(() => resolveMobileSessionIdentity(session), [session?._id, session?.access_token]);
  const accountId = isDailyBonusPlayable(identity) ? identity.accountId.trim() : null;
  const apiUrl = getMobileEnv().apiUrl;
  const query = useQuery<RewardedAdsAllowance | null, Error>({
    // Per account, so one member's numbers never show for the next.
    queryKey: ["rewarded-ads-allowance", apiUrl, accountId],
    enabled: accountId !== null,
    retry: false,
    staleTime: 60_000,
    queryFn: async () => {
      if (!isDailyBonusPlayable(identity)) return null;
      const client = await getSharedMobileApiClient(apiUrl);
      if (!client) return null;
      const status = await createRewardedAdsApi(client, identity).getStatus();
      return status.pointsPerAd === undefined ? null : { pointsPerAd: status.pointsPerAd, dailyCap: status.dailyCap };
    },
  });
  return query.isError ? null : (query.data ?? null);
}
