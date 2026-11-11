import mongoose from 'mongoose';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import {
  isPartnerPaidConversion,
  isPartnerPaidSource,
  partnerPaidConversionMongoMatch,
} from 'src/common/partner-paid';
import { hasOpenPartnerReversal } from 'src/common/partner-reversal';
import {
  isSyntheticPayoutConversion,
  SYNTHETIC_PAYOUT_OFFER_NAMES,
} from 'src/withdraw/synthetic-payout-conversion';

/**
 * The same ISO instant shape `UPSIZE_MAX_CAP_ENFORCE_FROM` accepts: an explicit
 * offset is required, because a bare date would be read in the host timezone
 * and shift the cut-over by hours (or a bare year would start it on 1 January).
 */
const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

let warnedInvalidValue: string | undefined;

/**
 * #3107 D3: the cut-over from which an Involve order approved at or after it is
 * Confirmed (withdrawable) only once the partner has paid GGC. Unset or blank is
 * off (today's rule). An unreadable value is also off, with one warning for each
 * run of the same value: paid-only for every order would hide money members
 * already saw as withdrawable, which the founder ruled out.
 */
export function resolvePaidOnlyWithdrawFrom(
  env: Record<string, string | undefined> = process.env,
): Date | null {
  const raw = (env.PAID_ONLY_WITHDRAW_FROM ?? '').trim();
  if (raw === '') return null;
  const parsed = ISO_INSTANT_PATTERN.test(raw) ? new Date(raw) : null;
  if (!parsed || !Number.isFinite(parsed.getTime())) {
    if (raw !== warnedInvalidValue) {
      warnedInvalidValue = raw;
      console.warn(
        `[paid-only] PAID_ONLY_WITHDRAW_FROM=${JSON.stringify(raw)} is not a valid ISO date; paid-only withdrawals stay off`,
      );
    }
    return null;
  }
  return parsed;
}

/** A real Date, the only stored time a Mongo `$lt` on a Date can match. */
function storedDate(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value
    : null;
}

/**
 * Approved at or after the cut-over: the stamp when the ingest wrote one;
 * otherwise the purchase time, because an order bought at or after the cut-over
 * cannot have been approved before it. No readable time at all is an old row:
 * approved before.
 */
function approvedOnOrAfter(row: Record<string, unknown>, from: Date): boolean {
  const approvedAt = storedDate(row.partner_approved_at);
  if (approvedAt) return approvedAt.getTime() >= from.getTime();
  const purchasedAt = storedDate(row.datetime_conversion);
  if (purchasedAt) return purchasedAt.getTime() >= from.getTime();
  return false;
}

/**
 * #3107 D3: the one "this order is Confirmed" rule, which is also "this order is
 * withdrawable". The withdraw gate, the member wallet list and the missing-order
 * view read it, and #3106 will lock the member amount on it. #3108 item 4: while
 * its opt-in switch is on, the gate and the member words also leave out a held
 * (flagged) order, which this rule does not read (see
 * withdraw/held-order-withdrawable.ts).
 *
 * Confirmed = stored approved (or legacy paid) AND one of:
 * - no cut-over is set (today's rule);
 * - an open take-back line (#3107 D3-B, `partner_reversal_open_at`): the order
 *   was Confirmed when the partner's reversal was taken back, and its debit is
 *   on the balance, so it stays counted whatever the cut-over says. Dropping it
 *   from the gate would take its cashback twice;
 * - not an Involve row (decision D: AccessTrade, Optimise and Impact keep
 *   today's rule until a test order proves a paid signal);
 * - money GoGoCash minted (quest prize, referral bonus): no partner pays it;
 * - approved before the cut-over (orders approved earlier stay withdrawable);
 * - the partner has paid GGC (`isPartnerPaidConversion`).
 */
export function isConfirmedConversion(
  row: Record<string, unknown>,
  paidOnlyFrom: Date | null,
): boolean {
  if (canonicalConversionStatus(row.conversion_status) !== 'approved')
    return false;
  if (paidOnlyFrom === null) return true;
  if (hasOpenPartnerReversal(row)) return true;
  if (!isPartnerPaidSource(row.source)) return true;
  if (isSyntheticPayoutConversion(row)) return true;
  if (!approvedOnOrAfter(row, paidOnlyFrom)) return true;
  return isPartnerPaidConversion(row);
}

/**
 * #3107 paid-only, for the "we tracked your purchase" notice: whether this
 * order, still waiting for the partner's approval, will also need the partner's
 * payment before it is Confirmed (withdrawable). It asks
 * {@link isConfirmedConversion} about the same row approved at the cut-over, so
 * the notice never promises the money sooner than the withdraw gate releases
 * it. The cut-over stands in for the approval time because an order still
 * pending when the notice goes out is, in practice, approved after the cut-over
 * (Involve validates for about 60 days); the rare order approved before it
 * becomes withdrawable sooner than the notice says, never later. A row the
 * partner has already paid does not wait. With no cut-over nothing waits.
 */
export function waitsForPartnerPayment(
  row: Record<string, unknown>,
  paidOnlyFrom: Date | null,
): boolean {
  return !isConfirmedConversion(
    {
      ...row,
      conversion_status: 'approved',
      partner_approved_at: paidOnlyFrom,
    },
    paidOnlyFrom,
  );
}

/**
 * The Mongo twin of {@link isConfirmedConversion} for a row whose status the
 * caller already matched as approved. One clause per branch, in the same order;
 * the spec checks the two agree row for row. Built fresh on every call, because
 * Mongoose mutates filters. `$type: 'date'` mirrors `storedDate`.
 */
export function confirmedAfterCutoverMongoMatch(paidOnlyFrom: Date): {
  $or: Record<string, unknown>[];
} {
  const from = new Date(paidOnlyFrom.getTime());
  return {
    $or: [
      // #3107 D3-B: an open take-back keeps its order counted (see isConfirmedConversion).
      { partner_reversal_open_at: mongoose.trusted({ $type: 'date' }) },
      { source: mongoose.trusted({ $nin: ['involve', null] }) },
      { quest_synthetic_reward: true },
      {
        offer_name: mongoose.trusted({
          $in: [...SYNTHETIC_PAYOUT_OFFER_NAMES],
        }),
      },
      { partner_approved_at: mongoose.trusted({ $type: 'date', $lt: from }) },
      {
        partner_approved_at: mongoose.trusted({ $not: { $type: 'date' } }),
        datetime_conversion: mongoose.trusted({ $type: 'date', $lt: from }),
      },
      {
        partner_approved_at: mongoose.trusted({ $not: { $type: 'date' } }),
        datetime_conversion: mongoose.trusted({ $not: { $type: 'date' } }),
      },
      ...(partnerPaidConversionMongoMatch().$or as Record<string, unknown>[]),
    ],
  };
}
