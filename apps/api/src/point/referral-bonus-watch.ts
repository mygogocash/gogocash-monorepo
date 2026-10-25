import {
  friendNetCashbackFrom,
  type FeeSingleton,
} from './referral-bonus-hook';
import {
  conversionConfiguredMaxCap,
  type ConversionCapIdentity,
  type OfferMaxCapIndex,
} from 'src/withdraw/conversion-offer-identity.util';
import {
  purchaseTermsFieldsOf,
  type PurchaseTermsFields,
} from 'src/withdraw/withdraw-conversion-cap';
import { referralBonusSatang } from './referral-bonus';
import {
  CANONICAL_APPROVED_CONVERSION_STATUS,
  foldPaidToApproved,
} from 'src/common/conversion-status';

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

/** Absent means the caller did not read it, so the row is judged as before. */
function sourceNoLongerApproved(conversionStatus: string | undefined): boolean {
  if (typeof conversionStatus !== 'string') return false;
  return (
    foldPaidToApproved(conversionStatus.trim().toLowerCase()) !==
    CANONICAL_APPROVED_CONVERSION_STATUS
  );
}

export function classifyBonusDebt(
  row: {
    referral_bonus_dispatch_status?: string;
    referral_bonus_dispatch_outcome?: string;
    referral_bonus_dispatch_next_attempt_at?: Date;
    updatedAt?: Date;
    /** The friend's cashback. What tells a rounded-away zero from a real one. */
    netCashback?: number;
    /** The purchase's stored status. Absent when the caller did not read it. */
    conversion_status?: string;
  },
  now: Date,
): BonusDebt {
  const status = row.referral_bonus_dispatch_status;
  const outcome = row.referral_bonus_dispatch_outcome;
  /*
   * The partner reversed the purchase after its bonus was marked. The sweep
   * only retries a bonus whose purchase is still approved, so this row never
   * moves again, and its clock alone would report it as stuck debt every
   * night. Nothing is owed on a rejected purchase. A settled bonus is judged
   * on its settlement below: clawing one back is a separate question.
   */
  if (status !== 'settled' && sourceNoLongerApproved(row.conversion_status)) {
    return { verdict: 'no_debt', reason: 'source_not_approved' };
  }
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
     * A zero bonus means two different things depending on when it was written.
     *
     * Before 19 September 2026 the bonus was floored to whole baht, so a friend
     * who earned under about ฿6.67 of cashback left their inviter ฿0 and it was
     * recorded as a normal settlement. Every one of those is real unpaid money.
     *
     * The floor is gone now, so a fresh zero means what it says: the friend
     * received no cashback, and a share of nothing is nothing.
     *
     * The friend's own cashback tells the two apart, which beats a cutoff date
     * — nothing here has to know when anything was deployed, and a row written
     * either side of it is read correctly.
     */
    if (outcome === 'zero_bonus') {
      return Number(row.netCashback) > 0
        ? { verdict: 'owed', reason: 'rounded_away' }
        : { verdict: 'no_debt', reason: 'zero_bonus' };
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
 * What an inviter is owed for one purchase, in whole satang.
 *
 * The payment's own arithmetic (`referralBonusSatang`: cut to the satang,
 * never rounded, #3106), so the report values a debt exactly as it would be
 * paid. A member can earn ฿0.15 of cashback in their own right, so ฿0.15 of
 * bonus is exactly as real; nothing here is floored to whole baht.
 *
 * Satang, not baht, because this gets summed across thousands of rows and baht
 * would carry a fraction into every addition.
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
  // #3106: cut, never round — the same arithmetic the payment uses.
  return referralBonusSatang(netCashback, clampedPercent);
}

export type BonusHeartbeat = {
  verdict: 'healthy' | 'not_marking' | 'unproven';
  /** Whether tonight's owed figure is worth believing. */
  trustworthy: boolean;
};

/**
 * Whether tonight's owed figure can be believed at all.
 *
 * The figure is counted from marks, and marks only exist on purchases that got
 * far enough to be marked. So a zero has two completely different meanings:
 * nobody is owed anything, or the step that writes the marks has stopped. Last
 * time it was the second one, and it went unnoticed for months precisely
 * because a broken pipeline and a quiet night produce the same number.
 *
 * Reporting a count without this beside it would rebuild that trap.
 */
export function readBonusHeartbeat(counts: {
  purchasesFinished: number;
  recordsWritten: number;
}): BonusHeartbeat {
  /*
   * Something was written, so the machinery demonstrably ran. The nightly
   * retry also writes to older rows, so this can be true on a night when no
   * new purchase finished at all — and that still proves the job is alive.
   */
  if (counts.recordsWritten > 0) {
    return { verdict: 'healthy', trustworthy: true };
  }
  /*
   * Purchases finished and not one of them was marked. This is the alarm: the
   * count will read zero tonight and every night after, and it will be wrong.
   */
  if (counts.purchasesFinished > 0) {
    return { verdict: 'not_marking', trustworthy: false };
  }
  /*
   * Nothing happened at all. A genuinely quiet night looks exactly like a
   * pipeline that stalled one step earlier, so this is not worth waking anyone
   * for — but it must not be reported as all clear either.
   */
  return { verdict: 'unproven', trustworthy: false };
}

/** One purchase's referral record, with the money figure already resolved. */
export type BonusDebtRow = {
  referral_bonus_dispatch_status?: string;
  referral_bonus_dispatch_outcome?: string;
  referral_bonus_dispatch_next_attempt_at?: Date;
  referral_bonus_dispatch_percent?: number;
  updatedAt?: Date;
  /**
   * The friend's cashback after the fee and the ceiling. Resolved by the
   * caller, because working it out needs the fee singleton and that knowledge
   * belongs with the payment engine, not with the watcher.
   */
  netCashback?: number;
  /** The purchase's stored status, so a reversed purchase is not read as debt. */
  conversion_status?: string;
};

export type BonusDebtSummary = {
  /** Total owed, in satang, so a night of rows adds up without drift. */
  owedSatang: number;
  /** The same total split by why — the split is what decides the reaction. */
  byReasonSatang: Record<string, number>;
  owedCount: number;
  /** Rows that are owed but could not be valued. Never folded in as zero. */
  unvaluedCount: number;
  heartbeat: BonusHeartbeat;
};

/**
 * One night's answer: how much is owed, split by why, and whether to believe it.
 *
 * The split matters as much as the total. "฿12 of rounding" and "฿12 that
 * broke" are the same number and call for completely different reactions, and
 * a single figure would flatten them into one shrug.
 */
export function summariseBonusDebt(input: {
  rows: readonly BonusDebtRow[];
  /** The rate in force now, for rows from before the rate was pinned. */
  livePercent: number;
  counts: { purchasesFinished: number; recordsWritten: number };
  now: Date;
}): BonusDebtSummary {
  const byReasonSatang: Record<string, number> = {};
  let owedSatang = 0;
  let owedCount = 0;
  let unvaluedCount = 0;

  for (const row of input.rows) {
    const { verdict, reason } = classifyBonusDebt(row, input.now);
    if (verdict !== 'owed') continue;
    owedCount += 1;
    /*
     * The rate pinned on the night it was earned, where there is one. An
     * operator editing the percentage must not reach backwards into a bonus
     * somebody already earned, so the report has to value it the same way the
     * payment will.
     */
    const percent = Number.isFinite(row.referral_bonus_dispatch_percent)
      ? Number(row.referral_bonus_dispatch_percent)
      : input.livePercent;
    let satang: number;
    try {
      satang = bonusOwedSatang(Number(row.netCashback), percent);
    } catch {
      /*
       * Owed, but we cannot say how much. Counted where somebody can see it
       * rather than folded in as zero, which would understate the debt in
       * exactly the silent way this whole step exists to end.
       */
      unvaluedCount += 1;
      continue;
    }
    owedSatang += satang;
    byReasonSatang[reason] = (byReasonSatang[reason] ?? 0) + satang;
  }

  return {
    owedSatang,
    byReasonSatang,
    owedCount,
    unvaluedCount,
    heartbeat: readBonusHeartbeat(input.counts),
  };
}

/**
 * One purchase, as the watcher needs to see it.
 *
 * The cashback figure comes from the payment engine's own formula rather than
 * being worked out again here. A second copy of that arithmetic would drift,
 * and a report that quietly disagrees with the payment would be worse than no
 * report at all. The fields it reads are the same ones the payout writer
 * hands the bonus engine, and the cap is chosen by the same
 * `conversionConfiguredMaxCap`, so a partner shop's live Max cap values the
 * debt exactly as it would be paid (#2847). `offerMaxCaps` is the batch's one
 * offers read (`loadOfferMaxCapIndex`).
 */
export function bonusDebtRowFrom(
  fee: FeeSingleton,
  doc: ConversionCapIdentity &
    PurchaseTermsFields & {
      payout?: number;
      datetime_conversion?: Date | string | null;
      createdAt?: Date | string | null;
      referral_bonus_dispatch_status?: string;
      referral_bonus_dispatch_outcome?: string;
      referral_bonus_dispatch_next_attempt_at?: Date;
      referral_bonus_dispatch_percent?: number;
      updatedAt?: Date;
      conversion_status?: string;
    },
  offerMaxCaps: OfferMaxCapIndex,
): BonusDebtRow {
  return {
    referral_bonus_dispatch_status: doc.referral_bonus_dispatch_status,
    referral_bonus_dispatch_outcome: doc.referral_bonus_dispatch_outcome,
    referral_bonus_dispatch_next_attempt_at:
      doc.referral_bonus_dispatch_next_attempt_at,
    referral_bonus_dispatch_percent: doc.referral_bonus_dispatch_percent,
    updatedAt: doc.updatedAt,
    conversion_status: doc.conversion_status,
    netCashback: friendNetCashbackFrom(fee, {
      // Missing payout reads as zero here exactly as it does in the payout
      // writer, so the report cannot disagree with the payment about it.
      sourceRawPayout: Number(doc.payout ?? 0),
      sourceMaxCap: conversionConfiguredMaxCap(doc, offerMaxCaps),
      sourceDatetimeConversion: doc.datetime_conversion,
      sourceFirstStoredAt: doc.createdAt,
      // #3106: a purchase with saved terms is valued on them, as it is paid.
      sourcePurchaseTerms: purchaseTermsFieldsOf(doc),
    }),
  };
}
