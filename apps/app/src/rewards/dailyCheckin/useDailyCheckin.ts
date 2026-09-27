import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";

import {
  DAILY_CHECKIN_BOOST_PLACEMENT_ID,
  type DailyCheckinGrant,
  type DailyCheckinScheduleResponse,
  type DailyCheckinStatusResponse,
} from "@gogocash/contracts";

import { RewardedAdError, type RewardedAdPlatformClient } from "@mobile/ads/rewardedAdClient.types";
import { resolvePlatformRewardedAdUnitId } from "@mobile/ads/rewardedAdConfig";
import { createRewardedAdsApi } from "@mobile/ads/rewardedAdsApi";
import { trackClientEvent } from "@mobile/analytics/bus";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
  type MobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv, isProductionMobileEnv } from "@mobile/config/env";
import { ToastContext } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { requestLegalAcceptancePrompt } from "@mobile/legal/legalAcceptanceRecheck";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { secureRandomUUID } from "@mobile/security/secureRandomId";

import {
  createDailyCheckinApi,
  isDailyCheckinBoostUnavailableError,
  isDailyCheckinDisabledError,
  isDailyCheckinOfflineError,
  isDailyCheckinTermsError,
  playDailyCheckinBoost,
} from "./dailyCheckinApi";
import { DAILY_REWARDS_COPY, DAILY_REWARDS_SHARED_COPY } from "./dailyCheckinCopy";
import {
  createDailyCheckinIdempotencyKeys,
  dailyRewardViewedProps,
  dailyRewardsClaimAnnouncement,
  resolveDailyRewardsBoostOffer,
  statusFromClaim,
  type DailyRewardsBoostOffer,
  type DailyRewardsBoostPhase,
} from "./dailyCheckinModel";
import { useDailyCheckinResume } from "./useDailyCheckinResume";

/**
 * Root of every Daily Rewards query key. Pull-to-refresh (I-home) refetches
 * `['daily-checkin']`, which covers the member status and the guest preview.
 */
export const DAILY_CHECKIN_QUERY_KEY = ["daily-checkin"] as const;

/** One key per member per Bangkok day, shared by every card instance. */
const idempotencyKeys = createDailyCheckinIdempotencyKeys(secureRandomUUID);

/** `daily_reward_viewed` fires once per app session. */
let viewedThisSession = false;

/** Test hook: a fresh session for the once-per-session view event. */
export function resetDailyRewardsViewedForTesting(): void {
  viewedThisSession = false;
}

/** One confirmed claim, for the card's one-shot celebration. */
export type DailyCheckinCelebration = {
  readonly nonce: number;
  readonly grant: DailyCheckinGrant;
};

export type DailyCheckinPhase = "hidden" | "loading" | "error" | "terms" | "guest" | "ready";

export type UseDailyCheckinResult = {
  readonly phase: DailyCheckinPhase;
  readonly status: DailyCheckinStatusResponse | null;
  /** Guest preview only. */
  readonly schedule: DailyCheckinScheduleResponse | null;
  /** The last contact failed on transport (no network). */
  readonly offline: boolean;
  readonly termsRequired: boolean;
  readonly claiming: boolean;
  readonly boostPhase: DailyRewardsBoostPhase;
  readonly boostOffer: DailyRewardsBoostOffer | null;
  readonly celebration: DailyCheckinCelebration | null;
  readonly claim: () => void;
  readonly watchBoost: () => void;
  readonly retry: () => void;
  readonly reviewTerms: () => void;
};

/** Re-read the status once this long after a rewarded ad whose mint is pending. */
const BOOST_PENDING_RECHECK_MS = 5_000;

function sameAccount(
  current: MobileSessionIdentity | null,
  started: MobileSessionIdentity,
): boolean {
  const currentId = current?.accountId?.trim() ?? "";
  return Boolean(currentId) && currentId === (started.accountId?.trim() ?? "");
}

/**
 * Daily Rewards data for the v2 Home card: the member status (or the public
 * schedule preview for a guest), the claim, and the optional ad boost.
 *
 * Backend data source only: fixtures and disabled sources hide the card
 * instead of painting a demo streak. The query key carries the account scope,
 * never a credential, so one member never reads another's cached status.
 */
export function useDailyCheckin(input: {
  readonly enabled: boolean;
  readonly adsEnabled: boolean;
  readonly adClient: RewardedAdPlatformClient;
}): UseDailyCheckinResult {
  const { adClient, adsEnabled, enabled } = input;
  const tc = useCopy();
  const toast = useContext(ToastContext);
  const queryClient = useQueryClient();
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const scope = resolveMobileSessionAccountScope(session);
  const signedIn = identity !== null && scope !== null;
  const active = enabled && env.accountDataSource === "backend";
  const [disabledByServer, setDisabledByServer] = useState(false);

  const statusKey = useMemo(
    () => [...DAILY_CHECKIN_QUERY_KEY, "status", env.apiUrl, scope ?? "anon"] as const,
    [env.apiUrl, scope],
  );
  const statusQuery = useQuery({
    enabled: active && signedIn && !disabledByServer,
    queryKey: statusKey,
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client || !identity) {
        throw new Error("Daily Rewards needs a signed-in API client.");
      }
      return createDailyCheckinApi(client, identity).getStatus();
    },
    retry: false,
    staleTime: 30_000,
  });

  const scheduleQuery = useQuery({
    enabled: active && !signedIn && !disabledByServer,
    queryKey: [...DAILY_CHECKIN_QUERY_KEY, "schedule", env.apiUrl],
    queryFn: async () => {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Daily Rewards needs an API client.");
      return createDailyCheckinApi(client).getSchedule();
    },
    retry: false,
    staleTime: 5 * 60_000,
  });

  const status = statusQuery.data ?? null;
  const dataStamp = statusQuery.dataUpdatedAt;
  // Claim-time failures are pinned to the data they happened on: the next
  // successful read (new dataUpdatedAt) clears them without an effect.
  const [claimOfflineAt, setClaimOfflineAt] = useState<number | null>(null);
  const [claimTermsAt, setClaimTermsAt] = useState<number | null>(null);
  const [claiming, setClaiming] = useState(false);
  const claimInFlight = useRef(false);
  const [celebration, setCelebration] = useState<DailyCheckinCelebration | null>(null);
  const nonceRef = useRef(0);

  const [boostPlaying, setBoostPlaying] = useState(false);
  const [boostPendingDay, setBoostPendingDay] = useState<string | null>(null);
  const [boostHidden, setBoostHidden] = useState(false);
  const boostInFlight = useRef(false);

  const statusError = statusQuery.isError ? statusQuery.error : null;
  const offline =
    isDailyCheckinOfflineError(statusError) || (claimOfflineAt !== null && claimOfflineAt === dataStamp);
  const termsRequired =
    isDailyCheckinTermsError(statusError) || (claimTermsAt !== null && claimTermsAt === dataStamp);

  let phase: DailyCheckinPhase;
  if (!active || disabledByServer) {
    phase = "hidden";
  } else if (!signedIn) {
    phase =
      scheduleQuery.isError && isDailyCheckinDisabledError(scheduleQuery.error)
        ? "hidden"
        : scheduleQuery.isPending
          ? "loading"
          : "guest";
  } else if (isDailyCheckinDisabledError(statusError)) {
    // Checked before cached data: a live kill switch unmounts even a warm card.
    phase = "hidden";
  } else if (status) {
    phase = "ready";
  } else if (statusQuery.isError) {
    phase = isDailyCheckinTermsError(statusError) ? "terms" : "error";
  } else {
    phase = "loading";
  }

  const boostPhase: DailyRewardsBoostPhase = boostPlaying
    ? "playing"
    : boostPendingDay !== null &&
        status?.day_key === boostPendingDay &&
        status.boost?.claimed !== true
      ? "pending"
      : "idle";

  const boostOffer =
    phase === "ready" && status && !boostHidden
      ? resolveDailyRewardsBoostOffer({
          status,
          adsEnabled,
          supportsRewardedAd: adClient.supportsRewardedAd,
        })
      : null;

  useEffect(() => {
    if (viewedThisSession) return;
    if (phase === "ready" && status) {
      viewedThisSession = true;
      trackClientEvent("daily_reward_viewed", dailyRewardViewedProps(status));
    } else if (phase === "guest") {
      viewedThisSession = true;
      trackClientEvent("daily_reward_viewed", dailyRewardViewedProps(null));
    }
  }, [phase, status]);

  const refetchStatus = statusQuery.refetch;
  const isFetching = statusQuery.isFetching;
  useDailyCheckinResume({
    enabled: active && signedIn && !disabledByServer,
    nextResetAt: status?.next_reset_at ?? null,
    onResume: () => {
      if (!isFetching) void refetchStatus();
    },
  });

  useEffect(() => {
    if (boostPendingDay === null) return;
    const timer = setTimeout(() => void refetchStatus(), BOOST_PENDING_RECHECK_MS);
    return () => clearTimeout(timer);
  }, [boostPendingDay, refetchStatus]);

  const claim = useCallback(async () => {
    if (claimInFlight.current || !status || status.cycle.claimed_today) return;
    if (!identity || !scope) return;
    const started = identity;
    trackClientEvent("daily_reward_claim_tapped", { cycle_day: status.cycle.current_day });
    claimInFlight.current = true;
    setClaiming(true);
    // Same key for every retry of this member's claim on this Bangkok day.
    const key = idempotencyKeys.keyFor(scope, status.day_key);
    const stamp = dataStamp;
    try {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Daily Rewards needs a signed-in API client.");
      const result = await createDailyCheckinApi(client, started).claim(key);
      if (!sameAccount(identityRef.current, started)) return;
      queryClient.setQueryData(statusKey, statusFromClaim(result));
      // A replay is success (the original grant); re-read to be sure of state.
      if (result.replayed) void queryClient.invalidateQueries({ queryKey: statusKey });
      nonceRef.current += 1;
      setCelebration({ nonce: nonceRef.current, grant: result.granted });
      playHaptic("rewardLanded");
      const line = dailyRewardsClaimAnnouncement(result.granted);
      AccessibilityInfo.announceForAccessibility(tc(line.template, line.values));
    } catch (error) {
      if (!sameAccount(identityRef.current, started)) return;
      if (isDailyCheckinDisabledError(error)) {
        setDisabledByServer(true);
      } else if (isDailyCheckinOfflineError(error)) {
        setClaimOfflineAt(stamp);
      } else if (isDailyCheckinTermsError(error)) {
        setClaimTermsAt(stamp);
      } else {
        toast?.show(tc(DAILY_REWARDS_COPY.claimError), { variant: "error" });
      }
    } finally {
      claimInFlight.current = false;
      setClaiming(false);
    }
  }, [dataStamp, env.apiUrl, identity, queryClient, scope, status, statusKey, tc, toast]);

  const watchBoost = useCallback(async () => {
    if (boostInFlight.current || !status || !boostOffer || !identity?.accountId) return;
    const started = identity;
    const userId = started.accountId?.trim() ?? "";
    trackClientEvent("daily_reward_boost_tapped", { cycle_day: status.cycle.current_day });
    const adUnitId = resolvePlatformRewardedAdUnitId({
      androidUnitId: process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID,
      appEnv: env.appEnv,
      iosUnitId: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
      isProductionDestination: isProductionMobileEnv(env),
      platformOS: Platform.OS,
    });
    if (!adUnitId) {
      toast?.show(tc(DAILY_REWARDS_COPY.boostUnavailable), { variant: "info" });
      return;
    }
    boostInFlight.current = true;
    setBoostPlaying(true);
    const dayKey = status.day_key;
    try {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) throw new Error("Daily Rewards needs a signed-in API client.");
      const rewarded = createRewardedAdsApi(client, started);
      const checkin = createDailyCheckinApi(client, started);
      const outcome = await playDailyCheckinBoost({
        requestPermit: () => rewarded.requestPermit({ placementId: DAILY_CHECKIN_BOOST_PLACEMENT_ID }),
        client: adClient,
        userId,
        adUnitId,
        refetchStatus: () => checkin.getStatus(),
      });
      if (!sameAccount(identityRef.current, started)) return;
      if (outcome.status) queryClient.setQueryData(statusKey, outcome.status);
      switch (outcome.result) {
        case "granted": {
          setBoostPendingDay(null);
          playHaptic("rewardLanded");
          const text = tc(DAILY_REWARDS_COPY.boostGranted, { points: boostOffer.points });
          AccessibilityInfo.announceForAccessibility(text);
          toast?.show(text, { variant: "success" });
          break;
        }
        case "pending":
          setBoostPendingDay(dayKey);
          break;
        case "no_fill":
          toast?.show(tc(DAILY_REWARDS_COPY.boostNoFill), { variant: "info" });
          break;
        case "dismissed":
          toast?.show(tc(DAILY_REWARDS_COPY.boostDismissed), { variant: "info" });
          break;
      }
    } catch (error) {
      if (!sameAccount(identityRef.current, started)) return;
      if (isDailyCheckinDisabledError(error)) {
        // Rewarded ads are off on the server: hide the boost, keep the card.
        setBoostHidden(true);
      } else if (isDailyCheckinBoostUnavailableError(error)) {
        void queryClient.invalidateQueries({ queryKey: statusKey });
        toast?.show(tc(DAILY_REWARDS_COPY.boostUnavailable), { variant: "info" });
      } else if (error instanceof RewardedAdError && error.code === "no_fill") {
        toast?.show(tc(DAILY_REWARDS_COPY.boostNoFill), { variant: "info" });
      } else {
        toast?.show(tc(DAILY_REWARDS_COPY.boostError), { variant: "error" });
      }
    } finally {
      boostInFlight.current = false;
      setBoostPlaying(false);
    }
  }, [adClient, boostOffer, env, identity, queryClient, status, statusKey, tc, toast]);

  const retry = useCallback(() => {
    if (signedIn) void statusQuery.refetch();
    else void scheduleQuery.refetch();
  }, [scheduleQuery, signedIn, statusQuery]);

  const reviewTerms = useCallback(() => {
    // Member-tapped only. 0 subscribers means no gate is mounted to answer.
    if (requestLegalAcceptancePrompt() === 0) {
      toast?.show(tc(DAILY_REWARDS_SHARED_COPY.termsUnavailable));
      return;
    }
    setClaimTermsAt(null);
  }, [tc, toast]);

  return {
    phase,
    status: phase === "ready" ? status : null,
    schedule: phase === "guest" ? (scheduleQuery.data ?? null) : null,
    offline,
    termsRequired,
    claiming,
    boostPhase,
    boostOffer,
    celebration,
    claim: () => {
      void claim();
    },
    watchBoost: () => {
      void watchBoost();
    },
    retry,
    reviewTerms,
  };
}
