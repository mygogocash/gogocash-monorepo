import type { UserRatingTier } from "@mobile/rating/types";

/**
 * Benefit key → English copy, for the tier ladder (#1426).
 *
 * WHY KEYS AND NOT PROSE. The API's credit-score config stores admin-authored
 * benefit prose in Mongo ("Basic cashback", "VIP support", …). This app
 * translates by REVERSE LOOKUP of the English string against a build-time
 * catalog, so anything authored in the database is structurally untranslatable —
 * 5 of the 7 seeded values have no catalog entry and would render English to a
 * Thai member, on the very page whose Thai was fixed in #1520.
 *
 * So the boundary is: the API owns WHICH benefits a tier grants (`benefit_keys`),
 * and this file owns HOW THEY READ. Admin can recompose tiers without shipping an
 * app release; the wording stays in the translation pipeline.
 *
 * ADDING A KEY: add it here AND give it Thai in
 * apps/app/src/messages/mobile-overlay.{en,th}.json — unless the English already
 * exists in a catalog, which is true for six of these because they were the app's
 * previous hardcoded benefit list.
 */
export const RATING_BENEFIT_COPY: Readonly<Record<string, string>> = {
  cashback_every_purchase: "Cashback on every purchase",
  standard_payout: "Standard payout (2–5 days)",
  all_quests: "Access to all GoGo Quests",
  priority_support: "Priority customer support",
  exclusive_quests: "Access to Exclusive Quests",
  exclusive_offers: "Exclusive offers",
  // New with #1426 — no prior catalog entry, so their Thai is newly authored in
  // the mobile overlay and wants a native review.
  vip_support: "VIP support",
  early_access: "Early access",
};

/** English copy for a benefit key, or null when this build does not know the key. */
export function ratingBenefitCopy(key: string): string | null {
  return RATING_BENEFIT_COPY[key] ?? null;
}

/**
 * Resolve benefit keys to English copy, dropping anything this build cannot name.
 *
 * Skipping is deliberate: admin can introduce a key an installed app has never
 * heard of, and rendering `some_new_perk` verbatim to a member is worse than
 * showing one fewer row. Translation happens at the call site so this stays pure.
 */
export function resolveBenefitCopy(keys: readonly string[]): string[] {
  return keys
    .map(ratingBenefitCopy)
    .filter((copy): copy is string => copy !== null);
}

/**
 * Split the ladder into what the member has now and what is still ahead.
 *
 * `locked` is the union of every HIGHER tier's keys, not just the next tier's, so
 * the page shows the full upside rather than one rung of it. Order follows the
 * ladder, and duplicates are dropped — keys are cumulative per tier in the API
 * seed, so the same key appears on several rungs.
 */
export function splitTierBenefits(
  tiers: readonly UserRatingTier[],
  currentTierName: string,
): { activeBenefits: string[]; lockedBenefits: string[] } {
  const index = tiers.findIndex((t) => t.name === currentTierName);
  if (index < 0) {
    // Unknown tier (e.g. the API's 'none' sentinel, or a renamed tier): claim no
    // benefits rather than guessing at a rung.
    return { activeBenefits: [], lockedBenefits: [] };
  }

  const activeKeys = tiers[index].benefit_keys;
  const activeSet = new Set(activeKeys);
  const lockedKeys: string[] = [];
  for (const tier of tiers.slice(index + 1)) {
    for (const key of tier.benefit_keys) {
      if (!activeSet.has(key) && !lockedKeys.includes(key)) {
        lockedKeys.push(key);
      }
    }
  }

  return {
    activeBenefits: resolveBenefitCopy(activeKeys),
    lockedBenefits: resolveBenefitCopy(lockedKeys),
  };
}
