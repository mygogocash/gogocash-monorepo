import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv, isProductionMobileEnv } from "@mobile/config/env";
import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";

import { DailyBonusCard } from "./DailyBonusCard";
import { DAILY_BONUS_COPY } from "./dailyBonusCopy";
import { dailyBonusToastForPlay } from "./dailyBonusPlay";
import { playRewardedAd } from "./playRewardedAd";
import { RewardedAdsSurface } from "./RewardedAdsSurface";
import { rewardedAdPlatformClient } from "./rewardedAdClient";
import { RewardedAdError } from "./rewardedAdClient.types";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";
import { resolveRewardedAdUnitId } from "./rewardedAdConfig";
import { createRewardedAdsApi } from "./rewardedAdsApi";

export type DailyBonusSectionProps = {
  client?: RewardedAdPlatformClient;
  enabled?: boolean;
};

export function DailyBonusSection({
  client = rewardedAdPlatformClient,
  enabled = isRewardedAdsEnabled(),
}: DailyBonusSectionProps) {
  return (
    <RewardedAdsSurface client={client} enabled={enabled}>
      <DailyBonusHost client={client} />
    </RewardedAdsSurface>
  );
}

function DailyBonusHost({ client }: { client: RewardedAdPlatformClient }) {
  const tc = useCopy();
  const { show } = useToast();
  const session = useMobileSessionSnapshot();
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const userId = identity?.accountId?.trim() ?? "";
  const signedIn = Boolean(identity);
  const [remainingToday, setRemainingToday] = useState<number | null>(null);
  const [dailyCap, setDailyCap] = useState(5);
  const [unavailable, setUnavailable] = useState(false);
  const [playing, setPlaying] = useState(false);
  const inFlight = useRef(false);

  const loadStatus = useCallback(async (requestIdentity: MobileSessionIdentity) => {
    try {
      const apiClient = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!apiClient) return;
      const next = await createRewardedAdsApi(
        apiClient,
        requestIdentity,
      ).getStatus();
      setRemainingToday(next.remainingToday);
      setDailyCap(next.dailyCap);
      setUnavailable(false);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setUnavailable(true);
      }
    }
  }, []);

  useEffect(() => {
    if (!identity) {
      setRemainingToday(null);
      setUnavailable(false);
      return;
    }
    void loadStatus(identity);
  }, [identity, loadStatus]);

  const onWatch = useCallback(async () => {
    if (inFlight.current || !identity) return;
    if (!userId) {
      show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
      return;
    }
    const env = getMobileEnv();
    const adUnitId = resolveRewardedAdUnitId({
      appEnv: env.appEnv,
      configured: process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID,
      isProductionDestination: isProductionMobileEnv(env),
    });
    if (!adUnitId) {
      show(tc(DAILY_BONUS_COPY.unavailable), { variant: "error" });
      return;
    }
    inFlight.current = true;
    setPlaying(true);
    try {
      const apiClient = await getSharedMobileApiClient(env.apiUrl);
      if (!apiClient) {
        show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
        return;
      }
      const result = await playRewardedAd({
        api: createRewardedAdsApi(apiClient, identity),
        adUnitId,
        client,
        userId,
      });
      await loadStatus(identity);
      show(tc(dailyBonusToastForPlay(result)), {
        variant: result.minted ? "success" : "info",
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === "REWARDED_ADS_DAILY_CAP") {
        await loadStatus(identity);
        show(tc(DAILY_BONUS_COPY.cap), { variant: "info" });
      } else if (error instanceof RewardedAdError && error.code === "no_fill") {
        show(tc(DAILY_BONUS_COPY.noFill), { variant: "info" });
      } else {
        show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
      }
    } finally {
      inFlight.current = false;
      setPlaying(false);
    }
  }, [client, identity, loadStatus, show, tc, userId]);

  return (
    <DailyBonusCard
      dailyCap={dailyCap}
      onWatch={() => {
        void onWatch();
      }}
      phase={playing ? "playing" : "ready"}
      remainingToday={remainingToday}
      signedIn={signedIn}
      unavailable={unavailable}
    />
  );
}
