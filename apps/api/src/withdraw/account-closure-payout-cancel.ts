import { ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import {
  releaseWithdrawReservation,
  type ReservationReleaseModels,
} from 'src/admin/withdraw-reservation-release';

import {
  ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  closurePayoutAttemptNumber,
} from './account-closure-payout';
import type {
  AccountClosurePayoutPort,
  AccountClosurePayoutUnderReject,
} from './account-closure-payout.port';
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
 * already rejected or returned is a replay and writes nothing. Under #3113
 * Call 4, a member whose earlier closure payout ended in `rejected` or
 * `returned` may re-file under a later attempt key (`account-closure:v1:2`,
 * ...), so both the cancel and the daily sweep inspect the whole closure key
 * family and act on any active unsent attempt.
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
 * deletion (so the new request sees it as already filed and skips filing a
 * duplicate), and the reject writes nothing (`deletion_pending`). The lock
 * meets a new deletion request and a closure filing on the same row, so
 * neither can commit around it.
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
 *
 * #6405 Part 20b: the sweep's two reads and the reject's reads and writes go
 * through `AccountClosurePayoutPort` (the fence too, as the first write), and
 * the reject's transaction is `TransactionPort.run`'s. The reservation release
 * and the activity row receive `tx` directly (`appendRequiredInTx`), so they
 * commit and abort with it.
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

/**
 * An interface, not an intersection, so the transaction inventory reads
 * `deps.transactions` as a `TransactionPort` (#6405 Part 20b).
 */
export interface AccountClosurePayoutCancelDeps extends ReservationReleaseModels {
  /** The reject's reads and writes and the fence (#6405 Part 20b). */
  store: Pick<
    AccountClosurePayoutPort,
    | 'assertWriteFence'
    | 'closurePayoutsInTransaction'
    | 'lockMemberWithNoDeletion'
    | 'rejectClosurePayoutInStatus'
    | 'liveHalvesOf'
    | 'rejectLiveHalvesInStatus'
  >;
  /** The reject's one transaction. */
  transactions: TransactionPort;
}

function compareClosurePayoutsNewestFirst(
  a: AccountClosurePayoutUnderReject,
  b: AccountClosurePayoutUnderReject,
  baseKey: string,
): number {
  const attemptA = closurePayoutAttemptNumber(a.idempotency_key, baseKey) ?? 0;
  const attemptB = closurePayoutAttemptNumber(b.idempotency_key, baseKey) ?? 0;
  return (
    attemptB - attemptA ||
    String(b._id ?? '').localeCompare(String(a._id ?? ''))
  );
}

/**
 * Strict string check for closure-payout cancellation: non-string stored
 * values (e.g. `['pending']`) must fail closed (`left`) instead of entering
 * automatic rejection while shared merge/wallet checks keep them reserved.
 */
export function isStrictUnsentClosureStatus(value: unknown): boolean {
  return typeof value === 'string' && isUnsentReservedWithdrawStatus(value);
}

/**
 * #3113 Call 4: selects which closure payout a deletion cancel inspects when
 * a member may have prior released attempts alongside a re-filed attempt:
 * 1. An unsent reserved payout (`pending` | `awaiting_payout_details`) first,
 *    so cancelling a re-filed deletion always takes back the active payout;
 * 2. Otherwise any non-released payout (`approved` | `paid` | `completed` |
 *    unknown/malformed), answered as `left`;
 * 3. Otherwise the newest released payout (`rejected` | `returned`), answered
 *    as `already_released`.
 */
export function selectClosurePayoutForCancel(
  payouts: readonly AccountClosurePayoutUnderReject[],
  baseKey: string = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
): AccountClosurePayoutUnderReject | null {
  if (payouts.length === 0) return null;
  const sorted = [...payouts].sort((a, b) =>
    compareClosurePayoutsNewestFirst(a, b, baseKey),
  );
  return (
    sorted.find((row) => isStrictUnsentClosureStatus(row.status)) ??
    sorted.find((row) => !isReleasedWithdrawStatus(row.status)) ??
    sorted[0]
  );
}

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
export async function findClosurePayoutsOfCancelledDeletions(
  store: Pick<
    AccountClosurePayoutPort,
    'closurePayoutOwnersInStatuses' | 'membersWithNoDeletion'
  >,
): Promise<string[]> {
  const stored = await store.closurePayoutOwnersInStatuses(
    ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
    UNSENT_STATUSES,
  );
  // Only member ids: one malformed stored value must not stop the sweep.
  const memberIds = stored.filter(
    (id): id is Types.ObjectId => id instanceof Types.ObjectId,
  );
  if (memberIds.length === 0) return [];
  const cancelled = await store.membersWithNoDeletion(memberIds);
  return cancelled.map((member) => String(member._id));
}

export async function rejectPendingAccountClosurePayout(
  deps: AccountClosurePayoutCancelDeps,
  userId: string,
  source: AccountClosurePayoutCancelSource = 'cancel',
): Promise<AccountClosurePayoutCancelOutcome> {
  const ownerId = new Types.ObjectId(userId);
  let outcome: AccountClosurePayoutCancelOutcome = { kind: 'absent' };
  await deps.transactions.run(async (tx) => {
    // Reset what an aborted attempt captured (gogocash-money-write, 5).
    outcome = { kind: 'absent' };
    // #6358 Part 2 D: the first write, before the member lock. Only the
    // daily sweep's run carries a fence; the member's own cancel has none.
    await deps.store.assertWriteFence(tx);
    outcome = await rejectInTransaction(deps, ownerId, source, tx);
    // #6758: the daily sweep is a worker job, so it honours the master
    // brake in its own process. Read as the last step before the commit:
    // a brake set while this reject ran throws here, the driver aborts the
    // transaction, and nothing of it commits (no status, no MyCashback
    // half, no reservation given back, no member-lock bump, no activity
    // row). The member's own cancel is an API route and is not braked, as
    // the admin reject on the API is not.
    if (source === 'daily_sweep') assertWithdrawalsEnabledForJob();
  });
  return outcome;
}

async function rejectInTransaction(
  deps: AccountClosurePayoutCancelDeps,
  ownerId: Types.ObjectId,
  source: AccountClosurePayoutCancelSource,
  tx: TransactionToken,
): Promise<AccountClosurePayoutCancelOutcome> {
  const payouts = await deps.store.closurePayoutsInTransaction(
    tx,
    ownerId,
    ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  );
  const payout = selectClosurePayoutForCancel(
    payouts,
    ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY,
  );
  if (!payout) return { kind: 'absent' };
  const status = canonicalWithdrawStatus(payout.status);
  if (isReleasedWithdrawStatus(payout.status)) {
    return { kind: 'already_released', status };
  }
  if (!isStrictUnsentClosureStatus(payout.status)) {
    return { kind: 'left', status };
  }

  // #5862 L-6: the member lock, before the first write, on a member whose
  // deletion is neither pending nor done. No match: the member asked to
  // delete again since (the payout is that deletion's now) or was erased.
  const member = await deps.store.lockMemberWithNoDeletion(tx, ownerId);
  if (!member) return { kind: 'deletion_pending' };

  const ended = await deps.store.rejectClosurePayoutInStatus(
    tx,
    payout._id,
    payout.status,
    ACCOUNT_CLOSURE_PAYOUT_CANCELLED_REASON,
  );
  // Its status moved since the read in this same transaction: an accountant
  // acted. Nothing is written; the caller logs it.
  if (!ended) {
    throw new ConflictException(
      'The closure payout changed while the deletion was being cancelled.',
    );
  }

  // Every MyCashback half still unsent moves with the parent; a half reserved
  // in a settled status would stay reserved, so that is refused.
  const companions = await deps.store.liveHalvesOf(tx, payout._id);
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
  const moved = await deps.store.rejectLiveHalvesInStatus(
    tx,
    payout._id,
    payout.status,
  );
  if (moved !== unsent) {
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
    tx,
  });
  await deps.adminActivity.appendRequiredInTx(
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
    tx,
  );
  return {
    kind: 'rejected',
    withdrawId: String(payout._id),
    companions: unsent,
  };
}
