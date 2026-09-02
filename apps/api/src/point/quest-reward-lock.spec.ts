import { savedRewardLockViolation } from './quest-reward-lock';

/**
 * Once a quest is running, a prize that has already been SAVED is fixed.
 * Entrants are competing for the amounts on their screen, and a prize table
 * that can still move is a promise that can still be broken.
 *
 * Adding a prize stays allowed: a new rank takes nothing away from anyone who
 * is already competing for an existing one.
 *
 * The rule replaced a confirmation prompt. A confirmation asks whether the
 * operator MEANT to break the promise; it does not stop them, and the person
 * whose prize changed never sees the dialog.
 */
const rank = (n: number, amount: number) => ({
  rank: n,
  reward: amount,
  currency: 'THB',
});

describe('savedRewardLockViolation', () => {
  const saved = [rank(1, 3000), rank(2, 2000), rank(3, 1000)];

  it('given the same prizes > then there is no violation', () => {
    expect(savedRewardLockViolation(saved, [...saved])).toBeNull();
  });

  it('given a prize added at the end > then it is allowed', () => {
    expect(
      savedRewardLockViolation(saved, [...saved, rank(4, 500)]),
    ).toBeNull();
  });

  it('given an existing amount changed > then it names the rank', () => {
    const violation = savedRewardLockViolation(saved, [
      rank(1, 3000),
      rank(2, 1500),
      rank(3, 1000),
    ]);

    expect(violation).toMatch(/2/);
    expect(violation).toMatch(/cannot/i);
    // Worded for a started quest, not a running one: the same lock applies
    // after the quest ends, where "while it runs" would be false.
    expect(violation).not.toMatch(/while the quest is running/i);
  });

  it('given an existing prize removed > then it is refused', () => {
    expect(
      savedRewardLockViolation(saved, [rank(1, 3000), rank(2, 2000)]),
    ).toMatch(/3/);
  });

  it('given the currency changed > then it is refused', () => {
    // A rank paying the same number in a different currency is a different
    // prize to the person receiving it.
    expect(
      savedRewardLockViolation(saved, [
        { rank: 1, reward: 3000, currency: 'USD' },
        rank(2, 2000),
        rank(3, 1000),
      ]),
    ).toMatch(/1/);
  });

  it('given every prize cleared > then it is refused rather than read as an empty table', () => {
    expect(savedRewardLockViolation(saved, [])).toBeTruthy();
  });

  it('given nothing saved yet > then anything is allowed', () => {
    // A quest that has never had a prize table is being built, not amended.
    expect(savedRewardLockViolation([], [rank(1, 100)])).toBeNull();
  });

  /**
   * Ranks are positions, so inserting in the middle renumbers everything after
   * it — which IS a change to prizes people are competing for, and is refused
   * for exactly that reason. Adding at the end is the way to add mid-quest.
   */
  it('given a prize inserted in the middle > then it is refused because it renumbers the rest', () => {
    expect(
      savedRewardLockViolation(saved, [
        rank(1, 3000),
        rank(2, 2500),
        rank(3, 2000),
        rank(4, 1000),
      ]),
    ).toBeTruthy();
  });
});
