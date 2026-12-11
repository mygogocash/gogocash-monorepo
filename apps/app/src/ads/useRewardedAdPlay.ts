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
import {
  DAILY_BONUS_CAP_TOAST,
  DAILY_BONUS_ERROR_TOAST,
  DAILY_BONUS_NO_FILL_TOAST,
  dailyBonusMintedToast,
  dailyBonusToastForPlay,
  type DailyBonusToast,
} from "./dailyBonusPlay";
import {
  isDailyBonusIdentityCurrent,
  isDailyBonusPlayable,
} from "./dailyBonusSession";
import {
  REWARDED_AD_CONFIRM_RETRY_DELAYS_MS,
  bonusPointsAdded,
  grantLooksNew,
  isRewardedAdsOffError,
  playRewardedAd,
  type RewardedAdPlayResult,
} from "./playRewardedAd";
import {
  REWARDED_AD_DOUBLE_COPY,
  doubleOfferKey,
  grantRefOfOffer,
} from "./rewardedAdDouble";
import { RewardedAdError } from "./rewardedAdClient.types";
import type { RewardedAdPlatformClient } from "./rewardedAdClient.types";
import { resolvePlatformRewardedAdUnitId } from "./rewardedAdConfig";
import {
  REWARDED_ADS_DAILY_BONUS_PLACEMENT,
  REWARDED_ADS_DOUBLE_REWARD_PLACEMENT,
  createRewardedAdsApi,
  type RewardedAdsDoubleOffer,
  type RewardedAdsStatusResponse,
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
  /**
   * Part of `playing`: the ad closed rewarded and the server's confirmation
   * is awaited, so the card says "Checking your points…".
   */
  confirming: boolean;
  /** The server's daily cap; 5 until the first status arrives. */
  dailyCap: number;
  /**
   * Grants the server says can be doubled today ("watch an ad to double it").
   * Empty until the first status arrives, or while the server's double is off.
   */
  doubleOffers: readonly RewardedAdsDoubleOffer[];
  /** Offers whose ad was watched and whose bonus the server has not shown yet. */
  doublePendingKeys: ReadonlySet<string>;
  /** The offer whose ad is loading or showing, by `doubleOfferKey`. */
  doublePlayingKey: string | null;
  /**
   * The member's bonus points (rewarded-ad points, never quest points) from
   * the server's status; null until it arrives, or from a server that does
   * not send it.
   */
  earnedPoints: number | null;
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
  /** Play the ad that doubles one offer. */
  watchDouble: (offer: RewardedAdsDoubleOffer) => void;
};

/** Re-read the status once this long after a watched double whose bonus was not visible yet. */
const DOUBLE_PENDING_RECHECK_MS = 5_000;
/**
 * A watched ad still unconfirmed when its toast went up: read the status
 * again this long after that, quietly, and say so if the points landed.
 */
const PENDING_GRANT_RECHECKS_MS: readonly number[] = [15_000, 45_000];
const NO_PENDING: ReadonlySet<string> = new Set();
const NO_OFFERS: readonly RewardedAdsDoubleOffer[] = [];

/**
 * Ads started on any card (Home and the Quest tab are separate hook
 * instances), daily and double alike. A newer ad reports for itself, so an
 * older pending ad's late re-check stays quiet once this has moved on.
 */
let adPlaysStarted = 0;

/** A watched daily ad whose points the server had not shown when its toast went up. */
type PendingGrant = {
  /** The bonus total from before its grant; null when no read had it. */
  earnedPoints: number | null;
  /** Who watched it: a re-check reads and speaks only for this account. */
  identity: MobileSessionIdentity;
  /** Its number in `adPlaysStarted`. */
  play: number;
  /** When its play started. */
  sinceMs: number;
};

/**
 * The re-check may say the pending ad's points landed only when no ad has
 * started since, on any card, and the status shows a grant since it started.
 * A double moves `lastGrantAt` too, and the permit is used up a moment before
 * the points are written, so when both totals are known (daily ads only) the
 * total must also have grown past the one from before the grant.
 */
function pendingGrantLanded(
  next: RewardedAdsStatusResponse,
  pending: PendingGrant,
): boolean {
  if (adPlaysStarted !== pending.play) return false;
  if (!grantLooksNew(next, pending.sinceMs)) return false;
  if (pending.earnedPoints === null || next.earnedPoints === undefined) return true;
  return next.earnedPoints > pending.earnedPoints;
}

function sameOffers(
  a: readonly RewardedAdsDoubleOffer[],
  b: readonly RewardedAdsDoubleOffer[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (offer, index) =>
        doubleOfferKey(offer) === doubleOfferKey(b[index]) &&
        offer.points === b[index].points,
    )
  );
}

function resolveAdUnitId(): string | null {
  const env = getMobileEnv();
  return resolvePlatformRewardedAdUnitId({
    androidUnitId: process.env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID,
    appEnv: env.appEnv,
    iosUnitId: process.env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
    isProductionDestination: isProductionMobileEnv(env),
    platformOS: Platform.OS,
  });
}

/**
 * The rewarded-ad play flow behind Home's Daily Bonus and the Quest tab's
 * Watch ads card (#4000): today's status, then permit, show and confirm through
 * `playRewardedAd`, with the toasts for a cap, no fill and an error. Both
 * surfaces use the server's one `daily_bonus` placement, so they share one
 * daily allowance. Mount it only inside `RewardedAdsSurface`.
 *
 * It also plays "watch an ad to double it" (`watchDouble`) on the
 * `double_reward` placement for the offers in the same status. A double uses
 * the same daily allowance. Whether it paid is read from the next status (the
 * offer is gone), never from the ad SDK.
 *
 * `watch` sends the rewarded-ad funnel (#4005) for both surfaces: card shown
 * (once per mount, when the member can act on it), tap, loaded, finished and
 * one outcome per tap. Nothing is sent after the signed-in account changes
 * mid-play, so a step is never credited to the next account. A double play
 * (`watchDouble`) sends no funnel events yet.
 */
export function useRewardedAdPlay(
  client: RewardedAdPlatformClient,
  { sourceSection, toastStatusErrors = true }: RewardedAdPlayOptions,
): RewardedAdPlayState {
  // `tc` and `show` are read through refs so the callbacks below keep one
  // identity for the hook's lifetime. `useCopy()` can hand back a new function
  // on a re-render; a status load that depended on it re-ran after every state
  // change, which only converged while every setter got an equal value, and a
  // surface that publishes `watchDouble` upward would loop on it.
  const tcLatest = useCopy();
  const { show: showLatest } = useToast();
  const tcRef = useRef(tcLatest);
  tcRef.current = tcLatest;
  const showRef = useRef(showLatest);
  showRef.current = showLatest;
  const tc = useCallback(
    (...args: Parameters<typeof tcLatest>) => tcRef.current(...args),
    [],
  );
  const show = useCallback(
    (...args: Parameters<typeof showLatest>) => showRef.current(...args),
    [],
  );
  const showDailyBonusToast = useCallback(
    (toast: DailyBonusToast) => {
      show(tc(toast.title, toast.titleValues), {
        detail: tc(toast.detail, toast.detailValues),
        icon: toast.icon,
        variant: toast.variant,
      });
    },
    [show, tc],
  );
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
  const [earnedPoints, setEarnedPoints] = useState<number | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** The last watched-but-unconfirmed ad; null when none is awaited. */
  const [pendingGrant, setPendingGrant] = useState<PendingGrant | null>(null);
  const [doubleOffers, setDoubleOffers] = useState<readonly RewardedAdsDoubleOffer[]>(NO_OFFERS);
  const [doublePlayingKey, setDoublePlayingKey] = useState<string | null>(null);
  const [doublePendingKeys, setDoublePendingKeys] = useState<ReadonlySet<string>>(NO_PENDING);
  /**
   * The play (daily or double) the card is busy with; null when none. A member
   * switch frees the card at once, and a play's own cleanup frees it only
   * while it still owns it.
   */
  const activePlay = useRef<symbol | null>(null);
  /**
   * Status reads started, and the newest one whose answer is on the card: an
   * older read that answers late never overwrites a newer one's numbers.
   */
  const statusReads = useRef(0);
  const statusShown = useRef(0);
  const funnel = useMemo<RewardedAdFunnelContext>(
    () => ({ placement: REWARDED_ADS_DAILY_BONUS_PLACEMENT, sourceSection }),
    [sourceSection],
  );
  const shownSent = useRef(false);

  const loadStatus = useCallback(
    async (
      requestIdentity: MobileSessionIdentity,
      gen: number,
      /** A background re-check: a failure stays silent. */
      { quiet = false }: { quiet?: boolean } = {},
    ): Promise<RewardedAdsStatusResponse | null> => {
      const read = ++statusReads.current;
      try {
        const apiClient = await getSharedMobileApiClient(getMobileEnv().apiUrl);
        if (!apiClient || gen !== loadGen.current) return null;
        const next = await createRewardedAdsApi(
          apiClient,
          requestIdentity,
        ).getStatus();
        if (gen !== loadGen.current) return null;
        // Still this caller's answer, but the card keeps the newer one.
        if (read < statusShown.current) return next;
        statusShown.current = read;
        setRemainingToday(next.remainingToday);
        setDailyCap(next.dailyCap);
        setEarnedPoints(next.earnedPoints ?? null);
        const offers = next.double?.offers ?? NO_OFFERS;
        // Same offers keep the same array, so a re-read changes nothing downstream.
        setDoubleOffers((previous) => (sameOffers(previous, offers) ? previous : offers));
        setUnavailable(false);
        return next;
      } catch (error) {
        if (gen !== loadGen.current || read < statusShown.current) return null;
        if (isRewardedAdsOffError(error)) {
          statusShown.current = read;
          setUnavailable(true);
          return null;
        }
        if (toastStatusErrors && !quiet) {
          showDailyBonusToast(DAILY_BONUS_ERROR_TOAST);
        }
        return null;
      }
    },
    [showDailyBonusToast, toastStatusErrors],
  );

  useEffect(() => {
    const gen = ++loadGen.current;
    // A new member (or none) never sees the last member's offers or pending state.
    setDoubleOffers(NO_OFFERS);
    setDoublePendingKeys(NO_PENDING);
    if (!playable) {
      setRemainingToday(null);
      setUnavailable(false);
      setPlaying(false);
      setConfirming(false);
      return;
    }
    void loadStatus(identity, gen);
  }, [identity, loadStatus, playable]);

  // Bonus points belong to the account: a new member (or none) never sees the last
  // member's total, unconfirmed ad or busy card, and can start an ad at once (the
  // last member's play cleans up only its own state), while a token refresh for
  // the same member keeps all of it.
  useEffect(() => {
    activePlay.current = null;
    setEarnedPoints(null);
    setPendingGrant(null);
    setPlaying(false);
    setConfirming(false);
    setDoublePlayingKey(null);
  }, [userId]);

  // Card shown: once per mount, the first time the member can act on the card
  // (signed in, ads on, today's allowance known; 0 left still counts).
  useEffect(() => {
    if (shownSent.current) return;
    if (!playable || unavailable || remainingToday === null) return;
    shownSent.current = true;
    trackRewardedAdCardShown(funnel, { remainingToday, dailyCap });
  }, [dailyCap, funnel, playable, remainingToday, unavailable]);

  // A watched double whose bonus had not landed: look once more after a
  // moment, then let the offer come back if the server still lists it.
  useEffect(() => {
    if (doublePendingKeys.size === 0 || !identity) return;
    const started = identity;
    const timer = setTimeout(() => {
      void loadStatus(started, loadGen.current).then(() => {
        if (isDailyBonusIdentityCurrent(identityRef.current, started)) {
          setDoublePendingKeys(NO_PENDING);
        }
      });
    }, DOUBLE_PENDING_RECHECK_MS);
    return () => clearTimeout(timer);
  }, [doublePendingKeys, identity, loadStatus]);

  // A watched ad whose points the server had not shown when its toast went up:
  // look again a little later and say so if they landed. After the last look
  // it stops; the card's own numbers follow every read either way.
  // Keyed on the pending ad, not the session, so a token refresh keeps the
  // looks; each one reads with the current token.
  useEffect(() => {
    if (pendingGrant === null) return;
    let done = false;
    const timers = PENDING_GRANT_RECHECKS_MS.map((delayMs, index) =>
      setTimeout(() => {
        const current = identityRef.current;
        if (done || !current || !isDailyBonusIdentityCurrent(current, pendingGrant.identity)) return;
        void loadStatus(current, loadGen.current, { quiet: true }).then((next) => {
          if (done || !isDailyBonusIdentityCurrent(identityRef.current, pendingGrant.identity)) return;
          if (next && pendingGrantLanded(next, pendingGrant)) {
            done = true;
            setPendingGrant(null);
            showDailyBonusToast(
              dailyBonusMintedToast(
                bonusPointsAdded(pendingGrant.earnedPoints, next.earnedPoints),
                next.remainingToday,
              ),
            );
          } else if (adPlaysStarted !== pendingGrant.play || index === PENDING_GRANT_RECHECKS_MS.length - 1) {
            // A newer ad reports for itself; after the last look, stop.
            done = true;
            setPendingGrant(null);
          }
        });
      }, delayMs),
    );
    return () => {
      done = true;
      timers.forEach(clearTimeout);
    };
  }, [loadStatus, pendingGrant, showDailyBonusToast]);

  const onWatch = useCallback(async () => {
    if (activePlay.current !== null || !playable) return;
    trackRewardedAdTapped(funnel);
    const started = identity;
    const adUnitId = resolveAdUnitId();
    if (!adUnitId) {
      trackRewardedAdOutcome(funnel, "error");
      show(tc(DAILY_BONUS_COPY.unavailable), { icon: "alert", variant: "error" });
      return;
    }
    const token = Symbol("daily-bonus-play");
    activePlay.current = token;
    setPlaying(true);
    // This ad reports for itself; an older unconfirmed one stops looking.
    const play = ++adPlaysStarted;
    setPendingGrant(null);
    const startedAtMs = Date.now();
    // The card is this play's while it holds the token: a member switch takes
    // it back for good, even when the same member returns and starts a newer ad.
    const stillOwner = () =>
      activePlay.current === token && isDailyBonusIdentityCurrent(identityRef.current, started);
    try {
      const apiClient = await getSharedMobileApiClient(getMobileEnv().apiUrl);
      if (!apiClient) {
        if (stillOwner()) {
          trackRewardedAdOutcome(funnel, "error");
          showDailyBonusToast(DAILY_BONUS_ERROR_TOAST);
        }
        return;
      }
      const result = await playRewardedAd({
        api: createRewardedAdsApi(apiClient, started),
        adUnitId,
        client,
        userId,
        // The card says "Checking your points…" meanwhile (`confirming`).
        confirmRetryDelaysMs: REWARDED_AD_CONFIRM_RETRY_DELAYS_MS,
        measurePointsAdded: true,
        isAbandoned: () => !stillOwner(),
        onAdLoaded: () => {
          if (stillOwner()) trackRewardedAdLoaded(funnel);
        },
        onAdFinished: (outcome) => {
          if (!stillOwner()) return;
          trackRewardedAdFinished(funnel, outcome);
          if (outcome === "rewarded") setConfirming(true);
        },
      });
      if (!stillOwner()) return;
      const after = await loadStatus(started, loadGen.current);
      if (!stillOwner()) return;
      let settled: RewardedAdPlayResult = result;
      if (!result.minted && result.reason === "reconciliation_pending") {
        const pending: PendingGrant = {
          earnedPoints: result.earnedPointsBefore ?? null,
          identity: started,
          play,
          sinceMs: startedAtMs,
        };
        if (after && pendingGrantLanded(after, pending)) {
          // The points landed between the last check and this read.
          const pointsAdded = bonusPointsAdded(pending.earnedPoints, after.earnedPoints);
          settled = {
            minted: true,
            permitId: result.permitId,
            remainingToday: after.remainingToday,
            ...(pointsAdded === undefined ? {} : { pointsAdded }),
          };
        } else {
          setPendingGrant(pending);
        }
      }
      trackRewardedAdOutcome(funnel, rewardedAdOutcomeForPlay(settled));
      showDailyBonusToast(dailyBonusToastForPlay(settled));
    } catch (error) {
      if (!stillOwner()) return;
      if (isRewardedAdsOffError(error)) {
        trackRewardedAdOutcome(funnel, "ads_off");
        setUnavailable(true);
        return;
      }
      if (error instanceof ApiError && error.code === "REWARDED_ADS_DAILY_CAP") {
        trackRewardedAdOutcome(funnel, "daily_cap");
        await loadStatus(started, loadGen.current);
        if (stillOwner()) showDailyBonusToast(DAILY_BONUS_CAP_TOAST);
      } else if (error instanceof RewardedAdError && error.code === "no_fill") {
        trackRewardedAdOutcome(funnel, "no_fill");
        showDailyBonusToast(DAILY_BONUS_NO_FILL_TOAST);
      } else {
        trackRewardedAdOutcome(funnel, "error");
        showDailyBonusToast(DAILY_BONUS_ERROR_TOAST);
      }
    } finally {
      const owner = stillOwner();
      if (activePlay.current === token) activePlay.current = null;
      if (owner) {
        setPlaying(false);
        setConfirming(false);
      }
    }
  }, [client, funnel, identity, loadStatus, playable, show, showDailyBonusToast, tc, userId]);

  const onWatchDouble = useCallback(
    async (offer: RewardedAdsDoubleOffer) => {
      if (activePlay.current !== null || !playable) return;
      const started = identity;
      const key = doubleOfferKey(offer);
      const adUnitId = resolveAdUnitId();
      if (!adUnitId) {
        show(tc(REWARDED_AD_DOUBLE_COPY.unavailable), { icon: "info", variant: "neutral" });
        return;
      }
      const token = Symbol("double-reward-play");
      activePlay.current = token;
      setPlaying(true);
      setDoublePlayingKey(key);
      // A double is a newer ad too: an unconfirmed daily ad stops claiming grants.
      adPlaysStarted += 1;
      // As for the daily ad: the card is this play's while it holds the token.
      const stillOwner = () =>
        activePlay.current === token && isDailyBonusIdentityCurrent(identityRef.current, started);
      try {
        const apiClient = await getSharedMobileApiClient(getMobileEnv().apiUrl);
        if (!apiClient) {
          if (stillOwner()) show(tc(REWARDED_AD_DOUBLE_COPY.error), { icon: "alert", variant: "error" });
          return;
        }
        const result = await playRewardedAd({
          api: createRewardedAdsApi(apiClient, started),
          adUnitId,
          client,
          userId,
          placementId: REWARDED_ADS_DOUBLE_REWARD_PLACEMENT,
          grant: grantRefOfOffer(offer),
        });
        if (!stillOwner()) return;
        const next = await loadStatus(started, loadGen.current);
        if (!stillOwner()) return;
        const stillOffered =
          next?.double?.offers.some((candidate) => doubleOfferKey(candidate) === key) ?? true;
        if (!result.minted && result.reason === "no_fill") {
          show(tc(REWARDED_AD_DOUBLE_COPY.noFill), { icon: "info", variant: "neutral" });
        } else if (!result.minted && result.reason === "dismissed_early") {
          show(tc(REWARDED_AD_DOUBLE_COPY.dismissed), { icon: "info", variant: "neutral" });
        } else if (result.minted || !stillOffered) {
          show(tc(REWARDED_AD_DOUBLE_COPY.granted, { points: offer.points }), {
            icon: "points",
            variant: "success",
          });
        } else {
          // Watched, but the server has not shown the bonus yet.
          setDoublePendingKeys((previous) => new Set([...previous, key]));
        }
      } catch (error) {
        if (!stillOwner()) return;
        if (isRewardedAdsOffError(error)) {
          setUnavailable(true);
          return;
        }
        if (error instanceof ApiError && error.code === "REWARDED_ADS_DAILY_CAP") {
          await loadStatus(started, loadGen.current);
          if (stillOwner()) showDailyBonusToast(DAILY_BONUS_CAP_TOAST);
        } else if (
          error instanceof ApiError &&
          error.code === "REWARDED_ADS_DOUBLE_UNAVAILABLE"
        ) {
          // Already doubled, reversed or past its day: re-read the offers.
          await loadStatus(started, loadGen.current);
          if (stillOwner()) {
            show(tc(REWARDED_AD_DOUBLE_COPY.unavailable), { icon: "info", variant: "neutral" });
          }
        } else if (error instanceof RewardedAdError && error.code === "no_fill") {
          show(tc(REWARDED_AD_DOUBLE_COPY.noFill), { icon: "info", variant: "neutral" });
        } else {
          show(tc(REWARDED_AD_DOUBLE_COPY.error), { icon: "alert", variant: "error" });
        }
      } finally {
        const owner = stillOwner();
        if (activePlay.current === token) activePlay.current = null;
        if (owner) {
          setPlaying(false);
          setDoublePlayingKey(null);
        }
      }
    },
    [client, identity, loadStatus, playable, show, showDailyBonusToast, tc, userId],
  );

  const watch = useCallback(() => {
    void onWatch();
  }, [onWatch]);

  const watchDouble = useCallback(
    (offer: RewardedAdsDoubleOffer) => {
      void onWatchDouble(offer);
    },
    [onWatchDouble],
  );

  return {
    confirming,
    dailyCap,
    doubleOffers,
    doublePendingKeys,
    doublePlayingKey,
    earnedPoints,
    playable,
    playing,
    remainingToday,
    signedIn: Boolean(identity),
    unavailable,
    watch,
    watchDouble,
  };
}
