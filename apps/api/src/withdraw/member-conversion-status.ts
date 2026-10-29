import { isConfirmedConversion } from 'src/common/confirmed-conversion';
import { REJECTED_CONVERSION_STATUSES } from 'src/common/conversion-rejection-reason';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { QUARANTINE_STATUS } from 'src/involve/postback-attribution';

import { isHoldStillUnderReview } from './member-held-status';

/**
 * #3095: the stored facts `isHoldStillUnderReview` reads, as a pipeline
 * projection. Built fresh on every call, because Mongoose mutates pipelines.
 */
export function memberHoldFactsProjection(): Record<string, string> {
  return {
    flag_reason: '$flag_reason',
    release_refused_reason: '$raw.release_refused_reason',
    hold_release: '$hold_release',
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
 * - Any other hold: `quarantined`, as stored. No release can pay it, and every
 *   app build files it under Failed with its own "On hold" label.
 * - Approved or legacy `paid`: `approved` (Confirmed), unless the cut-over is
 *   set and `isConfirmedConversion` says the order still waits for the
 *   partner's payment: then `pending`. A row without its paid-only facts is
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
      }
    | null
    | undefined,
  paidOnlyFacts: Record<string, unknown> | null | undefined,
  paidOnlyFrom: Date | null,
): unknown {
  const stored = row.conversion_status;
  const word = typeof stored === 'string' ? stored.trim().toLowerCase() : '';
  if (word === '') return stored;
  if (isHoldStillUnderReview(row, holdFacts ?? {})) return 'pending';
  if (word === QUARANTINE_STATUS) return stored;
  if (canonicalConversionStatus(word) === 'approved') {
    return paidOnlyFrom !== null &&
      !isConfirmedConversion(paidOnlyFacts ?? {}, paidOnlyFrom)
      ? 'pending'
      : 'approved';
  }
  if (MEMBER_REFUSAL_WORDS.has(word)) return 'rejected';
  return 'pending';
}
