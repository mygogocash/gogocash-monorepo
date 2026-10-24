import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";

import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv, isProductionMobileEnv } from "@mobile/config/env";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";

import { DAILY_BONUS_COPY } from "./dailyBonusCopy";
import { dailyBonusToastForPlay } from "./dailyBonusPlay";
import {
  isDailyBonusIdentityCurrent,
  isDailyBonusPlayable,
} from "./dailyBonusSession";
import { playRewardedAd } from "./playRewardedAd";
import { RewardedAdError } from "./rewardedAdClient.types";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";
import { resolvePlatformRewardedAdUnitId } from "./rewardedAdConfig";
import {
  createRewardedAdsApi,
  REWARDED_ADS_DAILY_BONUS_PLACEMENT,
} from "./rewardedAdsApi";
import {
  rewardedAdOutcomeForPlay,
  trackRewardedAdCardShown,
  trackRewardedAdFinished,
  trackRewardedAdLoaded,
  trackRewardedAdOutcome,
  trackRewardedAdTapped,
  type RewardedAdFunnelContext,
} from "./rewardedAdTelemetry";

export type RewardedAdPlayOptions = {
  /** The surface the funnel events name (#4005): Home's Daily Bonus or the Quest tab's card. */
  sourceSection: RewardedAdFunnelContext["sourceSection"];
  /**
   * Toast when the background status load fails for a reason other than a
   * 404. Home's Daily Bonus card stays on screen, so it says so. A surface that
   * stays hidden until the status arrives passes false: a member should not
   * read about an ad they were never shown.
   */
  toastStatusErrors?: boolean;
};

export type RewardedAdPlayState = {
  /** The server's daily cap; 5 until the first status arrives. */
  dailyCap: number;
  /** Signed in with an account id, so an ad can be credited. */
  playable: boolean;
  /** An ad is loading or showing. */
  playing: boolean;
  /** Ads left today from the server; null until the first status arrives. */
  remainingToday: number | null;
  signedIn: boolean;
  /** The server answered 404: rewarded ads are off server-side. */
  unavailable: boolean;
  watch: () => void;
};

function isAdsOffError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404;
}

/**
 * The rewarded-ad play flow behind Home's Daily Bonus and the Quest tab's
 * Watch ads card (#4000): today's status, then permit, show and confirm through
 * `playRewardedAd`, with the toasts for a cap, no fill and an error. Both
 * surfaces use the server's one `daily_bonus` placement, so they share one
 * daily allowance. Mount it only inside `RewardedAdsSurface`.
 *
 * It also sends the rewarded-ad funnel (#4005) for both surfaces: card shown
 * (once per mount, when the member can act on it), tap, loaded, finished and
 * one outcome per tap. Nothing is sent after the signed-in account changes
 * mid-play, so a step is never credited to the next account.
 */
export function useRewardedAdPlay(
  client: RewardedAdPlatformClient,
  { sourceSection, toastStatusErrors = true }: RewardedAdPlayOptions,
): RewardedAdPlayState {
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
  const funnel = useMemo<RewardedAdFunnelContext>(
    () => ({ placement: REWARDED_ADS_DAILY_BONUS_PLACEMENT, sourceSection }),
    [sourceSection],
  );
  const shownSent = useRef(false);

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
        if (toastStatusErrors) {
          show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
        }
      }
    },
    [show, tc, toastStatusErrors],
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

  // Card shown: once per mount, the first time the member can act on the card
  // (signed in, ads on, today's allowance known; 0 left still counts).
  useEffect(() => {
    if (shownSent.current) return;
    if (!playable || unavailable || remainingToday === null) return;
    shownSent.current = true;
    trackRewardedAdCardShown(funnel, { remainingToday, dailyCap });
  }, [dailyCap, funnel, playable, remainingToday, unavailable]);

  const onWatch = useCallback(async () => {
    if (inFlight.current || !playable) return;
    trackRewardedAdTapped(funnel);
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
      trackRewardedAdOutcome(funnel, "error");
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
        if (stillOwner()) {
          trackRewardedAdOutcome(funnel, "error");
          show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
        }
        return;
      }
      const result = await playRewardedAd({
        api: createRewardedAdsApi(apiClient, started),
        adUnitId,
        client,
        userId,
        onAdLoaded: () => {
          if (stillOwner()) trackRewardedAdLoaded(funnel);
        },
        onAdFinished: (outcome) => {
          if (stillOwner()) trackRewardedAdFinished(funnel, outcome);
        },
      });
      if (!stillOwner()) return;
      trackRewardedAdOutcome(funnel, rewardedAdOutcomeForPlay(result));
      await loadStatus(started, loadGen.current);
      if (!stillOwner()) return;
      show(tc(dailyBonusToastForPlay(result)), {
        variant: result.minted ? "success" : "info",
      });
    } catch (error) {
      if (!stillOwner()) return;
      if (isAdsOffError(error)) {
        trackRewardedAdOutcome(funnel, "ads_off");
        setUnavailable(true);
        return;
      }
      if (error instanceof ApiError && error.code === "REWARDED_ADS_DAILY_CAP") {
        trackRewardedAdOutcome(funnel, "daily_cap");
        await loadStatus(started, loadGen.current);
        if (stillOwner()) show(tc(DAILY_BONUS_COPY.cap), { variant: "info" });
      } else if (error instanceof RewardedAdError && error.code === "no_fill") {
        trackRewardedAdOutcome(funnel, "no_fill");
        show(tc(DAILY_BONUS_COPY.noFill), { variant: "info" });
      } else {
        trackRewardedAdOutcome(funnel, "error");
        show(tc(DAILY_BONUS_COPY.error), { variant: "error" });
      }
    } finally {
      inFlight.current = false;
      if (stillOwner()) setPlaying(false);
    }
  }, [client, funnel, identity, loadStatus, playable, show, tc, userId]);

  const watch = useCallback(() => {
    void onWatch();
  }, [onWatch]);

  return {
    dailyCap,
    playable,
    playing,
    remainingToday,
    signedIn: Boolean(identity),
    unavailable,
    watch,
  };
}
