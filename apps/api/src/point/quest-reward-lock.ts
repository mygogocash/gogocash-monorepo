export type LockedReward = {
  rank: number;
  reward: number;
  currency: string;
};

/**
 * Whether a reward save would disturb a prize that is ALREADY SAVED on a
 * running quest — and if so, which rank.
 *
 * Decided 2 Sep 2026. Previously a live prize could be changed behind a
 * confirmation prompt. A prompt asks whether the operator meant to break the
 * promise; it does not stop them, and the member whose prize changed never
 * sees the dialog. Once entrants are competing for the amounts on their
 * screen, those amounts are the product.
 *
 * ADDING stays allowed. A new rank takes nothing away from anyone already
 * competing for an existing one, and mid-quest sponsor money is a real reason
 * to extend the table.
 *
 * Ranks are positions, so inserting in the middle renumbers everything after
 * it — that IS a change to prizes people are competing for, and is refused on
 * the same grounds. Appending is the way to add mid-quest.
 *
 * Returns `null` when the save is allowed, or an operator-facing sentence
 * naming the rank that cannot move.
 */
export function savedRewardLockViolation(
  saved: readonly LockedReward[],
  next: readonly LockedReward[],
): string | null {
  // A quest that has never had a prize table is being built, not amended.
  if (saved.length === 0) return null;

  const byRank = new Map(next.map((reward) => [Number(reward.rank), reward]));

  for (const existing of saved) {
    const proposed = byRank.get(Number(existing.rank));
    if (!proposed) {
      return `Prize rank ${existing.rank} cannot be removed once the quest has started — entrants competed for it. You can add a new prize instead.`;
    }
    const sameAmount = Number(proposed.reward) === Number(existing.reward);
    const sameCurrency =
      String(proposed.currency || '').toUpperCase() ===
      String(existing.currency || '').toUpperCase();
    if (!sameAmount || !sameCurrency) {
      return `Prize rank ${existing.rank} cannot be changed once the quest has started — entrants competed for it. You can add a new prize instead.`;
    }
  }

  return null;
}
