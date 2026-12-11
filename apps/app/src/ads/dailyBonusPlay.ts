import type { CopyValues } from "@mobile/i18n/messages";
import type { ToastIcon, ToastVariant } from "@mobile/hooks/useToast";

import { DAILY_BONUS_COPY } from "./dailyBonusCopy";
import type { RewardedAdPlayResult } from "./playRewardedAd";

/**
 * A rewarded-ad toast: a short title saying what happened and a detail line
 * saying what is next. The strings are the English i18n keys; the hook
 * translates them with their values.
 */
export type DailyBonusToast = {
  readonly title: string;
  readonly titleValues?: CopyValues;
  readonly detail: string;
  readonly detailValues?: CopyValues;
  readonly icon: ToastIcon;
  readonly variant: ToastVariant;
};

/**
 * "+1 bonus point added", with what is left today under it. The number is
 * what the bonus total grew by; "Bonus points added" when no read can say.
 */
export function dailyBonusMintedToast(
  pointsAdded: number | undefined,
  remainingToday: number,
): DailyBonusToast {
  const left =
    remainingToday > 0
      ? {
          detail: DAILY_BONUS_COPY.remaining,
          detailValues: { remaining: remainingToday },
        }
      : { detail: DAILY_BONUS_COPY.cap };
  if (pointsAdded === undefined) {
    return { title: DAILY_BONUS_COPY.mintedAny, ...left, icon: "points", variant: "success" };
  }
  if (pointsAdded === 1) {
    return { title: DAILY_BONUS_COPY.mintedOne, ...left, icon: "points", variant: "success" };
  }
  return {
    title: DAILY_BONUS_COPY.minted,
    titleValues: { points: pointsAdded },
    ...left,
    icon: "points",
    variant: "success",
  };
}

const DAILY_BONUS_PENDING_TOAST: DailyBonusToast = {
  title: DAILY_BONUS_COPY.pending,
  detail: DAILY_BONUS_COPY.pendingDetail,
  icon: "pending",
  variant: "neutral",
};

const DAILY_BONUS_DISMISSED_TOAST: DailyBonusToast = {
  title: DAILY_BONUS_COPY.dismissed,
  detail: DAILY_BONUS_COPY.dismissedDetail,
  icon: "info",
  variant: "neutral",
};

export const DAILY_BONUS_NO_FILL_TOAST: DailyBonusToast = {
  title: DAILY_BONUS_COPY.noFill,
  detail: DAILY_BONUS_COPY.noFillDetail,
  icon: "info",
  variant: "neutral",
};

export const DAILY_BONUS_CAP_TOAST: DailyBonusToast = {
  title: DAILY_BONUS_COPY.capToast,
  detail: DAILY_BONUS_COPY.cap,
  icon: "info",
  variant: "neutral",
};

export const DAILY_BONUS_ERROR_TOAST: DailyBonusToast = {
  title: DAILY_BONUS_COPY.error,
  detail: DAILY_BONUS_COPY.errorDetail,
  icon: "alert",
  variant: "error",
};

/**
 * The toast after a play. Only a grant the server's status shows is "added";
 * a rewarded outcome the server has not confirmed yet says it is still being
 * checked, never that the points arrived.
 */
export function dailyBonusToastForPlay(result: RewardedAdPlayResult): DailyBonusToast {
  if (result.minted) {
    return dailyBonusMintedToast(result.pointsAdded, result.remainingToday);
  }
  const reason = result.reason;
  switch (reason) {
    case "no_fill":
      return DAILY_BONUS_NO_FILL_TOAST;
    case "reconciliation_pending":
      return DAILY_BONUS_PENDING_TOAST;
    case "dismissed_early":
      return DAILY_BONUS_DISMISSED_TOAST;
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
