import { useEffect, useRef, useState } from "react";

import { playHaptic } from "@mobile/lib/hapticMoment";
import type { UserRatingTier } from "@mobile/rating/types";

import { readScoreTierSeen, scoreLevelUpTier, writeScoreTierSeen } from "./scoreLevelUp";

/**
 * The level to celebrate on this visit, or null. Reads what this account last
 * saw on this device once the rating is in, records today's level, and plays
 * the success haptic for a move up: a level is a reward the server confirmed,
 * which is what `motion.haptic.rewardLanded` keeps that haptic for.
 *
 * No account id (signed out, fixtures) or a rating still loading: nothing.
 */
export function useScoreLevelUp({ accountId, ready, tier, tiers }: { accountId: string; ready: boolean; tier: string; tiers: readonly UserRatingTier[] }): string | null {
  const [celebrate, setCelebrate] = useState<string | null>(null);
  // The view model hands over a new ladder array on every render; key on its contents
  // so the store is read once per visit, not once per render.
  const ladderKey = tiers.map((entry) => `${entry.name}:${entry.min_score}`).join("|");
  const ladder = useRef(tiers);
  ladder.current = tiers;
  useEffect(() => {
    if (!ready || !accountId || !tier) return;
    let active = true;
    void (async () => {
      const seen = await readScoreTierSeen(accountId);
      if (!active) return;
      const reached = scoreLevelUpTier(ladder.current, seen, tier);
      if (seen !== tier) await writeScoreTierSeen(accountId, tier);
      if (!active || reached === null) return;
      setCelebrate(reached);
      playHaptic("rewardLanded");
    })();
    return () => {
      active = false;
    };
  }, [accountId, ladderKey, ready, tier]);
  return celebrate;
}
