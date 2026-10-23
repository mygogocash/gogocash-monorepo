import type { UserRatingTier } from "@mobile/rating/types";

/**
 * The level each account last saw on this device, so reaching a new level is
 * celebrated once: the first visit after the server moves the member up, and
 * never again for that level. Device-local like `onboardingSeen.ts` (a new
 * phone simply records the level without a party), but keyed per account so a
 * shared phone never celebrates one member's level for another.
 *
 * Versioned key: a redesign that should celebrate again bumps `.v1`.
 */
export const SCORE_TIER_SEEN_KEY_PREFIX = "gogocash.score.tierSeen.v1:";

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type ScoreTierSeenStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: ScoreTierSeenStore | null = null;

/** Node has no `localStorage` and is not "web", so the store is injectable (the `onboardingSeen` seam). */
export function setScoreTierSeenStoreForTests(store: ScoreTierSeenStore | null): void {
  storeOverride = store;
}

function webStore(): ScoreTierSeenStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<ScoreTierSeenStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

/** The level name this account last saw here, or null when it never has (or the store is unreadable). */
export async function readScoreTierSeen(accountId: string): Promise<string | null> {
  try {
    const store = await resolveStore();
    return (await store?.getItem(SCORE_TIER_SEEN_KEY_PREFIX + accountId)) ?? null;
  } catch {
    // Private browsing and blocked site data throw on access: no party is a better failure than a crash.
    return null;
  }
}

export async function writeScoreTierSeen(accountId: string, tier: string): Promise<void> {
  try {
    const store = await resolveStore();
    await store?.setItem(SCORE_TIER_SEEN_KEY_PREFIX + accountId, tier);
  } catch {
    // Non-fatal: the next visit records the level again.
  }
}

/**
 * The level to celebrate, or null. Only a move UP from a level this device saw
 * counts: a first visit (nothing seen), the same level, a drop, or a name the
 * ladder does not know (the API's 'none', a renamed tier) all stay quiet.
 */
export function scoreLevelUpTier(tiers: readonly UserRatingTier[], seen: string | null, current: string): string | null {
  if (seen === null || seen === current) return null;
  const from = tiers.findIndex((tier) => tier.name === seen);
  const to = tiers.findIndex((tier) => tier.name === current);
  if (from < 0 || to < 0) return null;
  return to > from ? current : null;
}
