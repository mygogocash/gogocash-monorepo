import type { CreditTier } from "@/types/adminModules";

/**
 * Map a numeric rating score to its tier.
 *
 * Single source of thresholds shared with the API default CreditScoreConfig
 * (#959): Bronze 0–200 / Silver 201–500 / Gold 501–800 / Platinum 801–1000.
 * Used by the Credit Score admin module, mock generator, and Users table Tier
 * column so a user's tier is identical everywhere.
 */
export function tierFromScore(score: number): CreditTier {
  if (score >= 801) return "platinum";
  if (score >= 501) return "gold";
  if (score >= 201) return "silver";
  return "bronze";
}

/** Metal-themed badge colors per rating tier. */
export const CREDIT_TIER_BADGE: Record<CreditTier, string> = {
  bronze:
    "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200",
  silver: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  gold: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-200",
  platinum: "bg-cyan-100 text-cyan-800 dark:bg-cyan-900/40 dark:text-cyan-200",
};
