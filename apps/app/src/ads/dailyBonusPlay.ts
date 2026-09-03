import type { RewardedAdPlayResult } from "./playRewardedAd";
import { DAILY_BONUS_COPY } from "./dailyBonusCopy";

export function dailyBonusToastForPlay(result: RewardedAdPlayResult): string {
  if (result.minted) return DAILY_BONUS_COPY.minted;
  if (result.reason === "no_fill") return DAILY_BONUS_COPY.noFill;
  if (result.reason === "reconciliation_pending") return DAILY_BONUS_COPY.pending;
  return DAILY_BONUS_COPY.dismissed;
}
