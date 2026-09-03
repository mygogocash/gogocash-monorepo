import type { RewardedAdPlayResult } from "./playRewardedAd";
import { DAILY_BONUS_COPY } from "./dailyBonusCopy";

export function dailyBonusToastForPlay(result: RewardedAdPlayResult): string {
  if (result.minted) return DAILY_BONUS_COPY.minted;
  const reason = result.reason;
  switch (reason) {
    case "no_fill":
      return DAILY_BONUS_COPY.noFill;
    case "reconciliation_pending":
      return DAILY_BONUS_COPY.pending;
    case "dismissed_early":
      return DAILY_BONUS_COPY.dismissed;
    default: {
      const exhaustive: never = reason;
      return exhaustive;
    }
  }
}
