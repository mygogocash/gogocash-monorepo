import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";

import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv, isProductionMobileEnv } from "@mobile/config/env";
import { isRewardedAdsEnabled } from "@mobile/config/featureFlags";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";

import { DailyBonusCard } from "./DailyBonusCard";
import { DAILY_BONUS_COPY } from "./dailyBonusCopy";
import { dailyBonusToastForPlay } from "./dailyBonusPlay";
import {
  isDailyBonusIdentityCurrent,
  isDailyBonusPlayable,
} from "./dailyBonusSession";
import { playRewardedAd } from "./playRewardedAd";
import { RewardedAdsSurface } from "./RewardedAdsSurface";
import { rewardedAdPlatformClient } from "./rewardedAdClient";
import { RewardedAdError } from "./rewardedAdClient.types";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";
import { resolvePlatformRewardedAdUnitId } from "./rewardedAdConfig";
import { createRewardedAdsApi } from "./rewardedAdsApi";

export type DailyBonusSectionProps = {
  client?: RewardedAdPlatformClient;
  enabled?: boolean;
};

function isAdsOffError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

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
  const playable = isDailyBonusPlayable(identity);
  const userId = playable ? identity.accountId.trim() : "";
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const loadGen = useRef(0);
  const [remainingToday, setRemainingToday] = useState<number | null>(null);
  const [dailyCap, setDailyCap] = useState(5);
  const [unavailable, setUnavailable] = useState(false);
  const [playing, setPlaying] = useState(false);
  const inFlight = useRef(false);

  const loadStatus = useCallback(
    async (requestIdentity: MobileSessionIdentity, gen: number) => {
      try {
        const apiClient = await getSharedMobileApiClient(getMobileEnv().apiUrl);
        if (!apiClient || gen !== loadGen.current) return;
        const next = await createRewardedAdsApi(
          apiClient,
          requestIdentity,
        ).getStatus();
        if (gen !== loadGen.current) return;
        setRemainingToday(next.remainingToday);
        setDailyCap(next.dailyCap);
        setUnavailable(false);
      } catch (error) {
        if (gen !== loadGen.current) return;
        if (isAdsOffError(error)) {
          setUnavailable(true);
          return;
        }
        show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
      }
    },
    [show, tc],
  );

  useEffect(() => {
    const gen = ++loadGen.current;
    if (!playable) {
      setRemainingToday(null);
      setUnavailable(false);
      setPlaying(false);
      return;
    }
    void loadStatus(identity, gen);
  }, [identity, loadStatus, playable]);

  const onWatch = useCallback(async () => {
    if (inFlight.current || !playable) return;
    const started = identity;
    const env = getMobileEnv();
    const adUnitId = resolvePlatformRewardedAdUnitId({
      androidUnitId: process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID,
      appEnv: env.appEnv,
      iosUnitId: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
      isProductionDestination: isProductionMobileEnv(env),
      platformOS: Platform.OS,
    });
    if (!adUnitId) {
      show(tc(DAILY_BONUS_COPY.unavailable), { variant: "error" });
      return;
    }
    inFlight.current = true;
    setPlaying(true);
    const stillOwner = () =>
      isDailyBonusIdentityCurrent(identityRef.current, started);
    try {
      const apiClient = await getSharedMobileApiClient(env.apiUrl);
      if (!apiClient) {
        if (stillOwner()) show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
        return;
      }
      const result = await playRewardedAd({
        api: createRewardedAdsApi(apiClient, started),
        adUnitId,
        client,
        userId,
      });
      if (!stillOwner()) return;
      await loadStatus(started, loadGen.current);
      if (!stillOwner()) return;
      show(tc(dailyBonusToastForPlay(result)), {
        variant: result.minted ? "success" : "info",
      });
    } catch (error) {
      if (!stillOwner()) return;
      if (isAdsOffError(error)) {
        setUnavailable(true);
        return;
      }
      if (error instanceof ApiError && error.code === "REWARDED_ADS_DAILY_CAP") {
        await loadStatus(started, loadGen.current);
        if (stillOwner()) show(tc(DAILY_BONUS_COPY.cap), { variant: "info" });
      } else if (error instanceof RewardedAdError && error.code === "no_fill") {
        show(tc(DAILY_BONUS_COPY.noFill), { variant: "info" });
      } else {
        show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
      }
    } finally {
      inFlight.current = false;
      if (stillOwner()) setPlaying(false);
    }
  }, [client, identity, loadStatus, playable, show, tc, userId]);

  return (
    <DailyBonusCard
      dailyCap={dailyCap}
      onWatch={() => {
        void onWatch();
      }}
      phase={playing ? "playing" : "ready"}
      playable={playable}
      remainingToday={remainingToday}
      signedIn={Boolean(identity)}
      unavailable={unavailable}
    />
  );
}
