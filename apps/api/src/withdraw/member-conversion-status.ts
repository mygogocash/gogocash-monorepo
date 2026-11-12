import { isConfirmedConversion } from 'src/common/confirmed-conversion';
import { REJECTED_CONVERSION_STATUSES } from 'src/common/conversion-rejection-reason';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { QUARANTINE_STATUS } from 'src/involve/postback-attribution';

import {
  isHeldFromWithdrawal,
  isHeldOrderExclusionEnabled,
} from './held-order-withdrawable';
import { isHoldStillUnderReview } from './member-held-status';

/**
 * #3095: the stored facts `isHoldStillUnderReview` reads, and (#3108 item 4)
 * the two `isHeldFromWithdrawal` reads, as a pipeline projection. Built fresh
 * on every call, because Mongoose mutates pipelines.
 */
export function memberHoldFactsProjection(): Record<string, string> {
  return {
    flag_reason: '$flag_reason',
    release_refused_reason: '$raw.release_refused_reason',
    hold_release: '$hold_release',
    flagged: '$flagged',
    partner_reversal_open_at: '$partner_reversal_open_at',
  };
}

/**
 * #3107 D3: the stored facts `isConfirmedConversion` reads, as a pipeline
 * projection. Read them before any stage rewrites `conversion_status`: a legacy
 * `paid` row counts as partner-paid only while it still reads `paid`. Built
 * fresh on every call, because Mongoose mutates pipelines.
 */
export function memberPaidOnlyFactsProjection(): Record<string, string> {
  return {
    conversion_status: '$conversion_status',
    source: '$source',
    offer_name: '$offer_name',
    quest_synthetic_reward: '$quest_synthetic_reward',
    datetime_conversion: '$datetime_conversion',
    partner_status: '$partner_status',
    partner_paid_at: '$partner_paid_at',
    partner_approved_at: '$partner_approved_at',
    partner_reversal_open_at: '$partner_reversal_open_at',
  };
}

/**
 * The stored refusals (#3131): the statuses `resolveMemberRejectionFields` gives
 * a reason type and the app shows as Failed. A member row sends each one as
 * `rejected`, so its word agrees with its reason type. `failed` is one of them.
 */
const MEMBER_REFUSAL_WORDS: ReadonlySet<string> = new Set(
  REJECTED_CONVERSION_STATUSES,
);

/**
 * #3107 (owner rule, 2 Oct 2026) and #3095 (owner rule D1, #3127): a member
 * list sends every conversion as Pending, Confirmed or Rejected, in the words
 * every app build already reads (`pending`, `approved`, `rejected`), so older
 * builds show the right state too. Member routes only; the admin keeps the
 * stored status.
 *
 * - No stored status: sent as stored. A read never invents a status.
 * - A hold the team can still release (`isHoldStillUnderReview`): `pending`.
 * - Any other hold (owner rule D1, 12 Nov 2026: no On hold): `rejected` when
 *   the shop rejected it (its original status is a refusal word), otherwise
 *   `pending`.
 * - Approved or legacy `paid` with the hold flag set and no open take-back line
 *   (`isHeldFromWithdrawal`, #3108 item 4), while `heldOrdersExcluded` is true
 *   (the opt-in switch `HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED` set to `1` or
 *   `true`; off by default): `pending`. The withdraw gate leaves it out.
 * - Any other approved or legacy `paid`: `approved` (Confirmed), unless the
 *   cut-over is set and `isConfirmedConversion` says the order still waits for
 *   the partner's payment: then `pending`. A row without its paid-only facts is
 *   never sent as Confirmed while the cut-over is set.
 * - `rejected`, `failed`, `reversed`, `cancelled`, `declined`: `rejected`.
 * - Every other word (`pending`, legacy `processing`, any open word): `pending`.
 *
 * Decide the rejection fields (`resolveMemberRejectionFields`) from the stored
 * status before sending this word: a cancelled or reversed order with no note
 * is typed by its own word.
 */
export function memberConversionStatusWord(
  row: {
    readonly conversion_status?: unknown;
    readonly original_conversion_status?: unknown;
  },
  holdFacts:
    | {
        readonly flag_reason?: unknown;
        readonly release_refused_reason?: unknown;
        readonly hold_release?: unknown;
        readonly flagged?: unknown;
        readonly partner_reversal_open_at?: unknown;
      }
    | null
    | undefined,
  paidOnlyFacts: Record<string, unknown> | null | undefined,
  paidOnlyFrom: Date | null,
  heldOrdersExcluded: boolean = isHeldOrderExclusionEnabled(),
): unknown {
  const stored = row.conversion_status;
  const word = typeof stored === 'string' ? stored.trim().toLowerCase() : '';
  if (word === '') return stored;
  if (isHoldStillUnderReview(row, holdFacts ?? {})) return 'pending';
  // Owner rule D1 (12 Nov 2026): no On hold for members. Only the shop's
  // own refusal is final; every other hold is still in process: Pending.
  if (word === QUARANTINE_STATUS) {
    const original = row.original_conversion_status;
    const originalWord =
      typeof original === 'string' ? original.trim().toLowerCase() : '';
    return MEMBER_REFUSAL_WORDS.has(originalWord) ? 'rejected' : 'pending';
  }
  if (canonicalConversionStatus(word) === 'approved') {
    // Still being checked, so Pending (never On hold). The withdraw gate
    // leaves it out on its own.
    if (heldOrdersExcluded && isHeldFromWithdrawal(holdFacts ?? {})) {
      return 'pending';
    }
    return paidOnlyFrom !== null &&
      !isConfirmedConversion(paidOnlyFacts ?? {}, paidOnlyFrom)
      ? 'pending'
      : 'approved';
  }
  if (MEMBER_REFUSAL_WORDS.has(word)) return 'rejected';
  return 'pending';
}
