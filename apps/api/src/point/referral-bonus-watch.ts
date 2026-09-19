/**
 * Deciding which unpaid inviter bonuses are actually money owed.
 *
 * Step 1 gave every completed purchase a record of whether its inviter has been
 * paid. Nothing read it. This is the part that reads it — and the hard half is
 * not the alerting, it is the question.
 *
 * Every obvious shortcut is wrong. Counting rows overcounts wildly, because most
 * shoppers were never invited by anybody. Counting everything unsettled
 * overcounts too: tonight's purchases are legitimately waiting for the next
 * pass. And counting only failures undercounts badly, because the largest class
 * of unpaid money is recorded as a perfectly normal settlement.
 */

/**
 * How long an unpaid bonus may sit past its own due time before we stop calling
 * it patience.
 *
 * The sweep runs once a night, so a bonus written just before midnight can
 * legitimately wait almost a full day for its first look. Three days means it
 * has been passed over three nights running, which is not a hiccup — and it is
 * still days rather than the months it took last time.
 */
const STUCK_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

export type BonusDebtVerdict = 'owed' | 'waiting' | 'no_debt';

export type BonusDebt = {
  verdict: BonusDebtVerdict;
  /** Why, in a word — this is what the nightly report splits by. */
  reason: string;
};

export function classifyBonusDebt(
  row: {
    referral_bonus_dispatch_status?: string;
    referral_bonus_dispatch_outcome?: string;
    referral_bonus_dispatch_next_attempt_at?: Date;
    updatedAt?: Date;
  },
  now: Date,
): BonusDebt {
  const status = row.referral_bonus_dispatch_status;
  const outcome = row.referral_bonus_dispatch_outcome;
  /*
   * Gave up. Eight nights of failures and the retry has stopped, so nothing
   * will heal this on its own. The outcome was never written — a failure
   * throws before there is one — so we do not even know what it would have
   * paid, which is precisely why a person has to look.
   */
  if (status === 'exhausted') {
    return { verdict: 'owed', reason: 'gave_up' };
  }
  if (status === 'settled') {
    /*
     * 'zero_bonus' does not mean the friend earned nothing. The bonus is
     * rounded down to a whole baht, so a friend who earned under about ฿6.67
     * of cashback leaves their inviter ฿0 — recorded as a normal settlement.
     * A member can earn ฿0.15 of cashback, so a ฿0.15 bonus is just as real.
     * These are owed, and until the rounding is removed they are invisible.
     */
    if (outcome === 'zero_bonus') {
      return { verdict: 'owed', reason: 'rounded_away' };
    }
    return { verdict: 'no_debt', reason: outcome ?? 'unknown' };
  }
  /*
   * Still unpaid. The question is whether anything is actually moving it.
   *
   * A healthy bonus always has a next move: a retry falls due in minutes, a
   * paused programme is pushed back an hour, and either way the next pass
   * rewrites the row and the clock restarts. So a due time that slid days into
   * the past means no pass has touched this row — the nightly job has stopped,
   * or the sweep cannot see it. That row will never reach 'gave up' and will
   * never be counted as a failure. It is silent forever, which is exactly how
   * months went by unnoticed.
   *
   * Before the first pass there is no due time yet, so fall back to when the
   * row was last written.
   */
  const dueAt = row.referral_bonus_dispatch_next_attempt_at ?? row.updatedAt;
  if (dueAt && now.getTime() - dueAt.getTime() > STUCK_AFTER_MS) {
    return { verdict: 'owed', reason: 'stuck' };
  }
  return { verdict: 'waiting', reason: status ?? 'unknown' };
}

/**
 * What an inviter is owed for one purchase, in satang, before any rounding.
 *
 * This deliberately does NOT reuse the payment engine's own maths. The engine
 * floors the bonus to whole baht, and that flooring is precisely what this step
 * exists to make visible: a friend who earned under about ฿6.67 of cashback
 * leaves their inviter ฿0, recorded as a perfectly correct settlement. A member
 * can earn ฿0.15 of cashback in their own right, so ฿0.15 of bonus is exactly
 * as real.
 *
 * Satang, not baht, because this gets summed across thousands of rows and baht
 * would carry a fraction into every addition. A percentage of a baht figure is
 * already a whole number of satang, so there is no division here at all and
 * only one rounding, at the end.
 */
export function bonusOwedSatang(netCashback: number, percent: number): number {
  /*
   * "We know it is nothing" and "we could not work it out" are different
   * answers, and a report that blurs them understates the debt — the exact
   * failure this step exists to end. An unreadable figure refuses, so the
   * caller has to count it as unvalued instead of silently as zero.
   */
  if (!Number.isFinite(netCashback)) {
    throw new Error('Referral bonus source cashback must be a finite number');
  }
  if (!Number.isFinite(percent)) {
    throw new Error('Referral bonus percent must be a finite number');
  }
  /*
   * A reversed purchase carries a negative cashback and owes nobody anything.
   * Left negative it would subtract from the nightly total and hide real debt
   * sitting on other rows.
   */
  if (netCashback <= 0) return 0;
  const clampedPercent = Math.min(100, Math.max(0, percent));
  return Math.round(netCashback * clampedPercent);
}
