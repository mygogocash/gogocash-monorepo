import { ConflictException } from '@nestjs/common';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';

import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  releaseWithdrawReservation,
  type ReservationReleaseModels,
} from 'src/admin/withdraw-reservation-release';

import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import type { Withdraw } from './schemas/withdraw.schema';
import { liveCompanionMongoFilter } from './withdraw-dual-payout';
import {
  canonicalWithdrawStatus,
  isReleasedWithdrawStatus,
  isReservedWithdrawStatus,
  isUnsentReservedWithdrawStatus,
} from './withdraw-status';

/**
 * #5862 R-L6 (security hunt, 8 Nov 2026): a member who asks to delete their
 * account gets their Confirmed balance filed as one fee-free closure payout
 * (#3113 decision 17). Cancelling the deletion used to leave that payout
 * filed, so asking and then cancelling gave one withdrawal with no fee.
 *
 * On cancel, the member's closure payout is rejected while it is still unsent
 * (`pending` or `awaiting_payout_details`), as the payout-details expiry job
 * rejects a request (#3473): the status and the reason in one compare-and-set
 * write, every live MyCashback half in the same unsent status with it, the
 * reservation given back through `releaseWithdrawReservation`, and one
 * `withdraw.status_changed` activity row written as `system`, all in one
 * transaction. A rejected row leaves the reserved statuses, so every balance
 * reader counts the money back into Available. Nothing else changes: no
 * amount, fee or rounding.
 *
 * An approved or paid payout is left alone: the money already left or is
 * about to, and the accountant decides (the caller logs a warning). A payout
 * already rejected or returned is a replay and writes nothing. One per
 * account, ever (`ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY`): a later deletion
 * request after this cancel files no new closure payout, as before.
 */
export const ACCOUNT_CLOSURE_PAYOUT_CANCEL_ACTOR_ID =
  'system:account-closure-payout-cancel';

/** The reason stored on the rejected payout; the member can read it. */
export const ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON =
  'You cancelled your account deletion, so this closure payout was cancelled. The money is back in your balance.';

export type AccountClosurePayoutCancelOutcome =
  | { kind: 'rejected'; withdrawId: string; companions: number }
  | { kind: 'absent' }
  | { kind: 'already_released'; status: string }
  | { kind: 'left'; status: string };

export type AccountClosurePayoutCancelDeps = ReservationReleaseModels & {
  withdrawModel: Model<Withdraw>;
  connection: Pick<Connection, 'startSession'>;
  adminActivity: Pick<AdminActivityService, 'appendRequired'>;
};

type StoredPayout = {
  _id: Types.ObjectId;
  status?: unknown;
  coupon_id?: unknown;
};

export async function rejectPendingAccountClosurePayout(
  deps: AccountClosurePayoutCancelDeps,
  userId: string,
): Promise<AccountClosurePayoutCancelOutcome> {
  const ownerId = new Types.ObjectId(userId);
  const session = await deps.connection.startSession();
  let outcome: AccountClosurePayoutCancelOutcome = { kind: 'absent' };
  try {
    await session.withTransaction(async () => {
      // Reset what an aborted attempt captured (gogocash-money-write, 5).
      outcome = { kind: 'absent' };
      outcome = await rejectInSession(deps, ownerId, session);
    });
  } finally {
    await session.endSession();
  }
  return outcome;
}

async function rejectInSession(
  deps: AccountClosurePayoutCancelDeps,
  ownerId: Types.ObjectId,
  session: ClientSession,
): Promise<AccountClosurePayoutCancelOutcome> {
  const payout = (await deps.withdrawModel
    .findOne(
      {
        user_id: ownerId,
        idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
      },
      { _id: 1, status: 1, coupon_id: 1 },
    )
    .session(session)
    .lean()
    .exec()) as StoredPayout | null;
  if (!payout) return { kind: 'absent' };
  const status = canonicalWithdrawStatus(payout.status);
  if (isReleasedWithdrawStatus(status)) {
    return { kind: 'already_released', status };
  }
  if (!isUnsentReservedWithdrawStatus(status)) return { kind: 'left', status };

  const ended = await deps.withdrawModel
    .findOneAndUpdate(
      { _id: payout._id, status: payout.status },
      {
        $set: {
          status: 'rejected',
          rejection_reason: ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
        },
      },
      { returnDocument: 'after', runValidators: true, session },
    )
    .lean()
    .exec();
  // Its status moved since the read in this same transaction: an accountant
  // acted. Nothing is written; the caller logs it.
  if (!ended) {
    throw new ConflictException(
      'The closure payout changed while the deletion was being cancelled.',
    );
  }

  // Every MyCashback half still unsent moves with the parent; a half reserved
  // in a settled status would stay reserved, so that is refused.
  const companions = (await deps.withdrawModel
    .find(liveCompanionMongoFilter(payout._id), { _id: 1, status: 1 })
    .session(session)
    .lean()
    .exec()) as Array<{ status?: unknown }>;
  if (
    companions.some(
      (row) =>
        isReservedWithdrawStatus(row.status) &&
        canonicalWithdrawStatus(row.status) !== status,
    )
  ) {
    throw new ConflictException(
      'A MyCashback half of the closure payout is not in the same state, so it was not cancelled.',
    );
  }
  const unsent = companions.filter(
    (row) => canonicalWithdrawStatus(row.status) === status,
  ).length;
  const moved = await deps.withdrawModel
    .updateMany(
      { ...liveCompanionMongoFilter(payout._id), status: payout.status },
      { $set: { status: 'rejected' } },
      { session },
    )
    .exec();
  if (Number(moved.matchedCount ?? 0) !== unsent) {
    throw new ConflictException(
      'A MyCashback half of the closure payout could not be cancelled with it.',
    );
  }

  const actor = {
    actor_type: 'system' as const,
    actor_id: ACCOUNT_CLOSURE_PAYOUT_CANCEL_ACTOR_ID,
  };
  await releaseWithdrawReservation(deps, {
    withdrawId: payout._id,
    couponId: payout.coupon_id,
    previousStatus: status,
    nextStatus: 'rejected',
    releaseLabel: 'a cancelled account deletion',
    actor,
    session,
  });
  await deps.adminActivity.appendRequired(
    {
      ...actor,
      action: 'withdraw.status_changed',
      entity_type: 'withdraw',
      entity_id: String(payout._id),
      summary: `Withdraw status ${status} → rejected: the member cancelled the account deletion`,
      metadata: {
        from: status,
        to: 'rejected',
        reason: 'account_deletion_cancelled',
        account_closure_payout: true,
        companion_status_changes: unsent,
      },
    },
    session,
  );
  return {
    kind: 'rejected',
    withdrawId: String(payout._id),
    companions: unsent,
  };
}
