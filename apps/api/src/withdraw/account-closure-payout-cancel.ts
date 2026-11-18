import { ConflictException } from '@nestjs/common';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';

import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { currentWriteFence } from 'src/common/scheduler-lock/scheduler-fence';
import type { User } from 'src/user/schemas/user.schema';
import {
  releaseWithdrawReservation,
  type ReservationReleaseModels,
} from 'src/admin/withdraw-reservation-release';

import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import type { Withdraw } from './schemas/withdraw.schema';
import { liveCompanionMongoFilter } from './withdraw-dual-payout';
import { assertWithdrawalsEnabledForJob } from './withdraw-gate';
import {
  AWAITING_PAYOUT_DETAILS,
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
 *
 * Review round 1, L-6: the cancel never fails on this reject (the deletion is
 * cleared first, and a member must always be able to keep their account), so
 * a reject that throws used to leave the payout filed with only an error
 * log. The daily deletion run now takes it back: `findClosurePayoutsOfCancelledDeletions`
 * finds every member with a still-unsent closure payout whose deletion is
 * neither pending nor done, and the same reject runs for each, its activity
 * row naming `source: 'daily_sweep'`. The cancel and the reject are not one
 * transaction on purpose: a payout that cannot be rejected (a MyCashback half
 * in another state) would then refuse the cancel, and the account would be
 * erased at the end of its grace window.
 *
 * Before its first write the reject locks the member row
 * (`withdraw_lock_seq`) on `deletion_requested_at: null, anonymized_at: null`.
 * A member who asked to delete again since keeps the payout for that
 * deletion (one per account, so the new request files none), and the reject
 * writes nothing (`deletion_pending`). The lock meets a new deletion request
 * and a closure filing on the same row, so neither can commit around it.
 *
 * #6358 Part 2 D: the daily sweep runs inside the scheduler write fence that
 * `UserService.purgeDueAccountDeletionsCron` captures when its run starts.
 * The first write of each reject's transaction, before the member lock, is
 * `currentWriteFence()?.assertInSession(session)`: after another process
 * took the scheduler lock over, it throws `WriteFenceLostError`, the
 * transaction aborts, and nothing is written (no status, no member-lock
 * bump, no activity row). The member's own cancel runs outside any fence and
 * writes as before; so does the sweep while SCHEDULER_LOCK_ENABLED is not
 * exactly `1`, and then nothing reads or writes `scheduler_locks`.
 *
 * #6758: the daily sweep's reject also reads the master brake
 * (`WITHDRAWALS_ENABLED=false`) as the last step of its transaction, so a
 * brake set while it runs aborts it whole. The member's own cancel does not.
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
  | { kind: 'left'; status: string }
  /** #5862 L-6: the member asked to delete again (or was erased) since. */
  | { kind: 'deletion_pending' };

/** #5862 L-6: who asked for the reject, named on its activity row. */
export type AccountClosurePayoutCancelSource = 'cancel' | 'daily_sweep';

export type AccountClosurePayoutCancelDeps = ReservationReleaseModels & {
  withdrawModel: Model<Withdraw>;
  userModel: Model<User>;
  connection: Pick<Connection, 'startSession'>;
  adminActivity: Pick<AdminActivityService, 'appendRequired'>;
};

/** The two statuses a closure payout can still be taken back from. */
const UNSENT_STATUSES = ['pending', AWAITING_PAYOUT_DETAILS] as const;

/**
 * #5862 review round 1, L-6: the members (24-hex ids) who have a still-unsent
 * closure payout and no deletion pending or done, so their deletion was
 * cancelled: a closure payout files only while the deletion is pending on
 * the member row it locks, and an erased member keeps `deletion_requested_at`
 * and gains `anonymized_at`. Reads every such payout, with no cap: there is at
 * most one per account, and only while it waits for the accountant. Each one
 * the reject takes back leaves the set.
 */
export async function findClosurePayoutsOfCancelledDeletions(deps: {
  withdrawModel: Pick<Model<Withdraw>, 'distinct'>;
  userModel: Pick<Model<User>, 'find'>;
}): Promise<string[]> {
  const stored = (await deps.withdrawModel
    .distinct('user_id', {
      idempotency_key: ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
      status: { $in: [...UNSENT_STATUSES] },
    })
    .exec()) as unknown[];
  // Only member ids: one malformed stored value must not stop the sweep.
  const memberIds = stored.filter(
    (id): id is Types.ObjectId => id instanceof Types.ObjectId,
  );
  if (memberIds.length === 0) return [];
  const cancelled = (await deps.userModel
    .find(
      {
        _id: { $in: memberIds },
        deletion_requested_at: null,
        anonymized_at: null,
      },
      { _id: 1 },
    )
    .lean()
    .exec()) as Array<{ _id: unknown }>;
  return cancelled.map((member) => String(member._id));
}

type StoredPayout = {
  _id: Types.ObjectId;
  status?: unknown;
  coupon_id?: unknown;
};

export async function rejectPendingAccountClosurePayout(
  deps: AccountClosurePayoutCancelDeps,
  userId: string,
  source: AccountClosurePayoutCancelSource = 'cancel',
): Promise<AccountClosurePayoutCancelOutcome> {
  const ownerId = new Types.ObjectId(userId);
  const session = await deps.connection.startSession();
  let outcome: AccountClosurePayoutCancelOutcome = { kind: 'absent' };
  try {
    await session.withTransaction(async () => {
      // Reset what an aborted attempt captured (gogocash-money-write, 5).
      outcome = { kind: 'absent' };
      // #6358 Part 2 D: the first write, before the member lock. Only the
      // daily sweep's run carries a fence; the member's own cancel has none.
      await currentWriteFence()?.assertInSession(session);
      outcome = await rejectInSession(deps, ownerId, source, session);
      // #6758: the daily sweep is a worker job, so it honours the master
      // brake in its own process. Read as the last step before the commit:
      // a brake set while this reject ran throws here, the driver aborts the
      // transaction, and nothing of it commits (no status, no MyCashback
      // half, no reservation given back, no member-lock bump, no activity
      // row). The member's own cancel is an API route and is not braked, as
      // the admin reject on the API is not.
      if (source === 'daily_sweep') assertWithdrawalsEnabledForJob();
    });
  } finally {
    await session.endSession();
  }
  return outcome;
}

async function rejectInSession(
  deps: AccountClosurePayoutCancelDeps,
  ownerId: Types.ObjectId,
  source: AccountClosurePayoutCancelSource,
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

  // #5862 L-6: the member lock, before the first write, on a member whose
  // deletion is neither pending nor done. No match: the member asked to
  // delete again since (the payout is that deletion's now) or was erased.
  const member = await deps.userModel
    .findOneAndUpdate(
      { _id: ownerId, deletion_requested_at: null, anonymized_at: null },
      { $inc: { withdraw_lock_seq: 1 } },
      { session, projection: { _id: 1 } },
    )
    .lean()
    .exec();
  if (!member) return { kind: 'deletion_pending' };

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
        source,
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
