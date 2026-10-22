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
import {
  designMixSampleDailySchedule,
  designMixSampleDailyStatus,
  isDesignMixSampleOn,
} from "@mobile/design/designMixSamples";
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
  isDailyCheckinSupersededError,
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
/**
 * The Terms prompt is an overlay on Home: accepting it fires no focus or
 * foreground event, so a card walled by a 428 status read would stay walled.
 * After the member opens the prompt from the card, the status is re-read this
 * often, at most this many times (one minute), until it stops answering 428.
 */
const TERMS_RECHECK_MS = 5_000;
const TERMS_RECHECK_LIMIT = 12;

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
  // Local design mix on sample accounts: sample days instead of the server,
  // and Claim does nothing (look only, until the admin step).
  const sample = isDesignMixSampleOn("homeDailyRewards");
  const active = enabled && (sample || env.accountDataSource === "backend");
  const [disabledByServer, setDisabledByServer] = useState(false);

  const statusKey = useMemo(
    () => [...DAILY_CHECKIN_QUERY_KEY, "status", env.apiUrl, scope ?? "anon"] as const,
    [env.apiUrl, scope],
  );
  const statusQuery = useQuery({
    enabled: active && signedIn && !disabledByServer,
    queryKey: statusKey,
    queryFn: async () => {
      if (sample) return designMixSampleDailyStatus(Date.now());
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client || !identity) {
        throw new Error("Daily Rewards needs a signed-in API client.");
      }
      return createDailyCheckinApi(client, identity).getStatus();
    },
    // A read that lost Bangkok midnight to a newer claim (409 SUPERSEDED) is
    // settled a moment later; retry it once rather than show an error.
    retry: (failures, error) => failures < 1 && isDailyCheckinSupersededError(error),
    retryDelay: 500,
    staleTime: 30_000,
  });

  const scheduleQuery = useQuery({
    enabled: active && !signedIn && !disabledByServer,
    queryKey: [...DAILY_CHECKIN_QUERY_KEY, "schedule", env.apiUrl],
    queryFn: async () => {
      if (sample) return designMixSampleDailySchedule();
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
  // Per-member UI state is tagged with the account it belongs to: the card
  // stays mounted across an account switch, and the next member must never
  // see the last one's celebration, pending boost or Terms re-checks.
  const accountKey = scope ?? "";
  const [celebration, setCelebration] = useState<{
    readonly scope: string;
    readonly value: DailyCheckinCelebration;
  } | null>(null);
  const ownCelebration = celebration?.scope === accountKey ? celebration.value : null;
  const nonceRef = useRef(0);

  /**
   * Set each time the member opens the Terms prompt from the card, pinned to
   * the data it happened on (like the claim failures above): the first
   * successful read lifts the wall and ends the re-checks for good, so a later
   * Terms change never starts them without a tap.
   */
  const [termsReview, setTermsReview] = useState<{
    readonly scope: string;
    readonly stamp: number;
    readonly tap: number;
  } | null>(null);

  const [boostPlaying, setBoostPlaying] = useState(false);
  const [boostPending, setBoostPending] = useState<{ readonly scope: string; readonly day: string } | null>(
    null,
  );
  const boostPendingDay = boostPending?.scope === accountKey ? boostPending.day : null;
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

  // Walled by a 428 status read after the member opened the Terms prompt:
  // re-read until the wall lifts (the status answers) or the window closes.
  // The read goes around the query on purpose: a refetch of a query with no
  // data resets it to pending, which would flash the shimmer over the wall on
  // every tick. Only a successful read lands in the cache; a 428 (or any other
  // failure) leaves the wall exactly as it is.
  const statusTermsWall = isDailyCheckinTermsError(statusError);
  const termsRecheckInFlight = useRef(false);
  const recheckTerms = useCallback(async () => {
    const started = identityRef.current;
    if (termsRecheckInFlight.current || !started) return;
    termsRecheckInFlight.current = true;
    try {
      const client = await getSharedMobileApiClient(env.apiUrl);
      if (!client) return;
      const next = await createDailyCheckinApi(client, started).getStatus();
      if (!sameAccount(identityRef.current, started)) return;
      queryClient.setQueryData(statusKey, next);
    } catch {
      // Still 428 (not accepted yet) or unreachable: the next tick tries again.
    } finally {
      termsRecheckInFlight.current = false;
    }
  }, [env.apiUrl, queryClient, statusKey]);
  useEffect(() => {
    if (
      !termsReview ||
      termsReview.scope !== accountKey ||
      termsReview.stamp !== dataStamp ||
      !statusTermsWall
    ) {
      return;
    }
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      void recheckTerms();
      if (tries >= TERMS_RECHECK_LIMIT) clearInterval(timer);
    }, TERMS_RECHECK_MS);
    return () => clearInterval(timer);
  }, [accountKey, dataStamp, recheckTerms, statusTermsWall, termsReview]);

  const claim = useCallback(async () => {
    if (sample || claimInFlight.current || !status || status.cycle.claimed_today) return;
    if (!identity || !scope) return;
    const started = identity;
    const startedScope = scope;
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
      // A status read that left before the claim committed (a focus or
      // foreground re-read, pull-to-refresh) would land on top of this answer
      // and bring Claim back. Drop it: the claim response is the newer truth.
      await queryClient.cancelQueries({ queryKey: statusKey });
      if (!sameAccount(identityRef.current, started)) return;
      queryClient.setQueryData(statusKey, statusFromClaim(result));
      // A replay is success (the original grant); re-read to be sure of state.
      if (result.replayed) void queryClient.invalidateQueries({ queryKey: statusKey });
      nonceRef.current += 1;
      setCelebration({ scope: startedScope, value: { nonce: nonceRef.current, grant: result.granted } });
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
      } else if (isDailyCheckinSupersededError(error)) {
        // The next Bangkok day was already claimed and nothing was written:
        // not a failure. Re-read, as after a replay.
        void queryClient.invalidateQueries({ queryKey: statusKey });
      } else {
        // The claim failed, as the toast says: one failure haptic. Offline is not
        // one (the claim may have landed), nor the Terms wall or a superseded day.
        playHaptic("saveFailed");
        toast?.show(tc(DAILY_REWARDS_COPY.claimError), { variant: "error" });
      }
    } finally {
      claimInFlight.current = false;
      setClaiming(false);
    }
  }, [dataStamp, env.apiUrl, identity, queryClient, sample, scope, status, statusKey, tc, toast]);

  const watchBoost = useCallback(async () => {
    if (boostInFlight.current || !status || !boostOffer || !identity?.accountId) return;
    const started = identity;
    const startedScope = accountKey;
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
      if (outcome.status) {
        // Same rule as the claim: an older in-flight read must not undo this one.
        await queryClient.cancelQueries({ queryKey: statusKey });
        if (!sameAccount(identityRef.current, started)) return;
        queryClient.setQueryData(statusKey, outcome.status);
      }
      switch (outcome.result) {
        case "granted": {
          setBoostPending(null);
          playHaptic("rewardLanded");
          const text = tc(DAILY_REWARDS_COPY.boostGranted, { points: boostOffer.points });
          AccessibilityInfo.announceForAccessibility(text);
          toast?.show(text, { variant: "success" });
          break;
        }
        case "pending":
          setBoostPending({ scope: startedScope, day: dayKey });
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
  }, [accountKey, adClient, boostOffer, env, identity, queryClient, status, statusKey, tc, toast]);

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
    // A fresh object each tap restarts the one-minute window.
    setTermsReview((previous) => ({ scope: accountKey, stamp: dataStamp, tap: (previous?.tap ?? 0) + 1 }));
    // Terms accepted earlier (after the re-check window closed): read now.
    if (statusTermsWall) void recheckTerms();
  }, [accountKey, dataStamp, recheckTerms, statusTermsWall, tc, toast]);

  return {
    phase,
    status: phase === "ready" ? status : null,
    schedule: phase === "guest" ? (scheduleQuery.data ?? null) : null,
    offline,
    termsRequired,
    claiming,
    boostPhase,
    boostOffer,
    celebration: ownCelebration,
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
