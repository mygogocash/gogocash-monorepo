import mongoose from 'mongoose';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';

/**
 * Coming back for an inviter bonus that has not settled.
 *
 * The payout writer marks every completed purchase with whether its inviter has
 * been paid, BEFORE the payment is attempted, so a crash cannot lose one. This
 * is the other half: the nightly pass that picks those marks up again.
 *
 * Deliberately not an outbox. This repo has four, and they exist to manufacture
 * exactly-once delivery for effects that are not themselves idempotent. The
 * bonus writer already keys every payout off a deterministic receipt number, so
 * a replay cannot pay twice — the conversion IS the row, and a second
 * collection would only add a way for the two to disagree.
 */

/** Stop retrying after this many attempts and leave the row on the record. */
export const REFERRAL_DISPATCH_MAX_ATTEMPTS = 8;

/**
 * How many unsettled bonuses one nightly pass will pick up.
 *
 * A ceiling on attempts stops ONE row spinning; it does nothing about a mistake
 * that makes every row look unsettled. This bounds that worst case to a visible
 * batch rather than the whole history in a single night.
 */
export const REFERRAL_DISPATCH_SWEEP_LIMIT = 200;

/** How long to wait after a failure before the next attempt. */
const REFERRAL_DISPATCH_RETRY_MS = 15 * 60 * 1000;

/** How long to stand off while payouts are switched off entirely. */
const REFERRAL_DISPATCH_PAUSED_MS = 60 * 60 * 1000;

export type ReferralSweepPlan = {
  $set: Record<string, unknown>;
  $inc?: Record<string, number>;
};

export function planReferralBonusSweep(input: {
  outcome?: string;
  failed?: boolean;
  errorKind?: string;
  attempts: number;
  now: Date;
}): ReferralSweepPlan {
  const attempts = Math.max(0, Math.floor(input.attempts));
  /*
   * 'disabled' is not a failure and not a settlement — it is the emergency
   * hold saying "not now". Spending an attempt on it would let an operator who
   * holds payouts for a week come back to find real money marked permanently
   * unpayable. A hold costs time, never budget.
   *
   * 'awaiting_stamp' (#3101) is the same answer for one friend: their account
   * carries no sign-up stamp yet, so whether they qualify is unknown. It waits
   * for the backfill on the same terms. ('ineligible', a friend stamped
   * `false`, is a settlement and falls through below.)
   */
  if (input.outcome === 'disabled' || input.outcome === 'awaiting_stamp') {
    return mongoose.trusted({
      $set: {
        referral_bonus_dispatch_status: 'pending',
        referral_bonus_dispatch_next_attempt_at: new Date(
          input.now.getTime() + REFERRAL_DISPATCH_PAUSED_MS,
        ),
      },
    });
  }
  if (input.failed) {
    const next = attempts + 1;
    if (next >= REFERRAL_DISPATCH_MAX_ATTEMPTS) {
      return mongoose.trusted({
        $set: {
          referral_bonus_dispatch_status: 'exhausted',
          referral_bonus_dispatch_last_error: input.errorKind ?? 'UnknownError',
        },
        $inc: { referral_bonus_dispatch_attempts: 1 },
      });
    }
    return mongoose.trusted({
      $set: {
        referral_bonus_dispatch_status: 'failed',
        referral_bonus_dispatch_last_error: input.errorKind ?? 'UnknownError',
        referral_bonus_dispatch_next_attempt_at: new Date(
          input.now.getTime() + REFERRAL_DISPATCH_RETRY_MS,
        ),
      },
      $inc: { referral_bonus_dispatch_attempts: 1 },
    });
  }
  return mongoose.trusted({
    $set: {
      referral_bonus_dispatch_status: 'settled',
      referral_bonus_dispatch_outcome: input.outcome ?? 'unknown',
      referral_bonus_dispatch_settled_at: input.now,
    },
  });
}

/** Which completed purchases still owe their inviter, and are due another go. */
export function unsettledBonusFilter(
  now: Date,
  skip: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  return {
    /*
     * Not the ones this very pass just attempted. A purchase completed minutes
     * ago is marked owed and completed, so without this the sweep would retry a
     * bonus the loop above tried seconds earlier — harmless, because the receipt
     * number makes a replay a no-op, but pointless work on a money path.
     */
    ...(skip.size ? { _id: mongoose.trusted({ $nin: [...skip] }) } : {}),
    /*
     * The source fence. A cashback can be REVERSED between the failed attempt
     * and the retry, and without this a refunded purchase would quietly grow
     * its inviter a bonus days after the refund.
     *
     * `conversion_status` is the fence that holds in production: the partner
     * re-read passes approved -> rejected on to ingest, which rewrites only the
     * status. A reversed row is left owed and untouched, so it is picked up
     * again only if its source returns to approved. Same stored spellings as
     * the first pass in handleCron. `legacy_point_reconciliation_status` would
     * move to 'quarantined' through `reverseCompletedPurchaseConversion`, which
     * nothing in production calls yet, and `add_point` is weaker still:
     * nothing sets it back to false. Do not relax the status clause trusting
     * either to cover this.
     */
    conversion_status: approvedConversionStatusMongoMatch(),
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    referral_bonus_dispatch_status: mongoose.trusted({
      $in: ['pending', 'failed'],
    }),
    /*
     * A range test never matches a field that is not there. The completion
     * write starts this counter at zero so it always exists — this clause
     * tolerates a row written before that, rather than silently skipping it
     * forever.
     */
    $and: [
      {
        $or: [
          {
            referral_bonus_dispatch_attempts: mongoose.trusted({
              $lt: REFERRAL_DISPATCH_MAX_ATTEMPTS,
            }),
          },
          {
            referral_bonus_dispatch_attempts: mongoose.trusted({
              $exists: false,
            }),
          },
        ],
      },
    ],
    $or: [
      {
        referral_bonus_dispatch_next_attempt_at: mongoose.trusted({
          $lte: now,
        }),
      },
      {
        referral_bonus_dispatch_next_attempt_at: mongoose.trusted({
          $exists: false,
        }),
      },
    ],
  };
}

/**
 * The KIND of a failure, safe to store and to show an operator.
 *
 * Never the message. A database or provider error on this path routinely
 * carries a member id, a phone number or a document fragment, and this value
 * lands in a durable record that somebody reads.
 */
export function referralDispatchErrorKind(error: unknown): string {
  if (error instanceof Error && typeof error.name === 'string' && error.name) {
    return error.name.slice(0, 80);
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' || typeof code === 'number') {
    return `code:${String(code).slice(0, 40)}`;
  }
  return 'UnknownError';
}
