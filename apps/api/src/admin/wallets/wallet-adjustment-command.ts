import { ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';

import {
  mongoFilter,
  mongoIn,
  requireObjectId,
  requireTrimmedString,
} from 'src/common/mongo-query';

import type {
  AdminActivityService,
  AppendActivityInput,
} from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import type { RewardKind } from '../rewards/reward-record';
import type { CompensationOrderRecord } from '../rewards/compensation-order';
import type { User } from 'src/user/schemas/user.schema';
import {
  NOT_MERGED,
  mergedAccountRefusal,
  mergedKeyOwners,
} from 'src/user/merged-account-lock';
import { assertNotOwnMemberCredit } from '../two-person-approval';
import type { WalletAdjustment } from './schemas/wallet-adjustment.schema';
import {
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from './frozen-wallet-refusal';
import {
  recordPayoutAfterWrite,
  recordPayoutSource,
  resolvePayoutRecordDualWrite,
  type PayoutDualWriteDb,
} from 'src/withdraw/payout-record-dual-write';

/**
 * The one write path for a `walletadjustments` row (#3483).
 *
 * `POST /admin/wallets/:userId/adjust` and the Create Reward grant (once its
 * switch is on) both land here, so a reward written by either route has the
 * same shape, the same idempotency rule and the same audit row. Both also get
 * the same refusal of a credit to a frozen wallet (#5124).
 */

export type WalletAdjustmentEffect = {
  type: 'credit' | 'debit';
  amount: number;
  currency: 'THB' | 'USD';
  reason: string;
  reward_kind?: RewardKind;
  reference?: string;
  /** #3114: the order a compensation pays for, resolved before the write. */
  compensation_order?: CompensationOrderRecord;
  /**
   * #4179: set only on a compensation marked not for an order, whose
   * `reference` is its support ticket. It never carries `compensation_order`.
   * Hashed and stored.
   */
  not_for_order?: true;
  /**
   * #3504 S1: set only by a reward list row, as the contract keeps it in the
   * key's effect: the row's `pay_at` in UTC milliseconds, or null when the
   * row sent none. Undefined for every other write, whose hash stays as it
   * was. Hashed, never stored.
   */
  pay_at?: number | null;
};

/**
 * Hash binding an Idempotency-Key to one effect. A credit without reward
 * fields hashes exactly as before #3483, so retrying a command staged by an
 * older admin build still matches its first write. A compensation that names
 * its order hashes the order too (#3114), a compensation marked not for an
 * order hashes the mark (#4179), and a reward list row hashes its `pay_at`
 * too (#3504 S1). The admin computes the same string for what its wallet
 * panel sends (walletAdjustmentCommandStorage.ts, which sends no mark yet);
 * keep the key order.
 */
export function walletAdjustmentEffectHash(
  effect: WalletAdjustmentEffect,
): string {
  const order = effect.compensation_order;
  const canonical = order
    ? {
        amount: effect.amount,
        currency: effect.currency,
        order_number: order.order_number,
        order_partner: order.partner,
        order_shop_offer_id: order.shop_offer_id,
        reason: effect.reason,
        reference: effect.reference ?? null,
        reward_kind: effect.reward_kind,
        type: effect.type,
      }
    : effect.reward_kind
      ? {
          amount: effect.amount,
          currency: effect.currency,
          // #4179: only a compensation marked not for an order sets the mark.
          ...(effect.not_for_order === true ? { not_for_order: true } : {}),
          // #3504 S1: only a list row sets pay_at, so every other hash keeps
          // its exact JSON (keys stay in this order).
          ...(effect.pay_at !== undefined ? { pay_at: effect.pay_at } : {}),
          reason: effect.reason,
          reference: effect.reference ?? null,
          reward_kind: effect.reward_kind,
          type: effect.type,
        }
      : {
          amount: effect.amount,
          currency: effect.currency,
          reason: effect.reason,
          type: effect.type,
        };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** The 409 when a key already names another adjustment; the reward list reads it as `key_conflict`. */
export const WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE =
  'This Idempotency-Key is already bound to a different wallet adjustment.';

export type WalletAdjustmentWriteDeps = {
  userModel: Model<User>;
  walletAdjustmentModel: Model<WalletAdjustment>;
  connection: Connection;
  adminActivity: Pick<AdminActivityService, 'appendRequired'>;
};

export type WalletAdjustmentWriteInput = {
  userId: string;
  effect: WalletAdjustmentEffect;
  actor: AdminActor;
  idempotencyKey: string;
  /**
   * Runs inside the transaction after the per-user lock and the replay check,
   * before the row is written: the debit balance check, or a refusal when the
   * key was already spent by another record type. Throw to write nothing.
   */
  beforeWrite?: (session: ClientSession) => Promise<void>;
  /**
   * #3504 S0: also refuse a CREDIT to a closed account (#5124's
   * `isAccountClosed`: anonymized, or a deletion scheduled), read from the
   * member row this write locks, after the replay check and `beforeWrite`,
   * before the frozen check. Create Reward and, since #5376, "Add extra
   * cashback" set it. A merged account never gets here: the lock refuses it.
   */
  refuseClosedAccount?: boolean;
  /**
   * #5376: also refuse a CREDIT to a disabled account (#5325's
   * `isAccountDisabled`), from the same locked row, after the closed check
   * and before the frozen check. It turns the closed check on too, whatever
   * `refuseClosedAccount` says, so an anonymized account (also disabled) is
   * always refused as closed. "Add extra cashback" and Create Reward (the
   * single give, a list row and a later payout) set it.
   */
  refuseDisabledAccount?: boolean;
  /**
   * #3504 S2: the new row's `_id`, chosen by the caller so it can tell its
   * own row from one another request wrote under the same key (the reward
   * list's read-again), and name the row inside `beforeWrite` (the reward
   * schedule worker). Unset: Mongo picks one, as before.
   */
  adjustmentId?: Types.ObjectId;
  /**
   * #3504 S2: set only by the reward schedule worker. Stored on the reward
   * record it pays, never hashed (the effect's pay_at is): the later
   * payout's id, its pay_at, and whether it paid more than 5 minutes late.
   */
  scheduledPayout?: {
    scheduled_id: Types.ObjectId;
    pay_at: Date;
    late: boolean;
  };
  activity: (adjustmentId: string) => AppendActivityInput;
};

/**
 * `commitWalletAdjustment` plus whether this call wrote the row (`created`) or
 * found it already written under the same key and effect (a replay). The
 * reward list (#3504 S1) answers `replayed` from it.
 */
export async function commitWalletAdjustmentWithOutcome(
  deps: WalletAdjustmentWriteDeps,
  input: WalletAdjustmentWriteInput,
): Promise<{ adjustment: Record<string, unknown>; created: boolean }> {
  const { effect, actor } = input;
  const memberId = requireObjectId(input.userId, 'user id');
  const userId = memberId.toHexString();
  const idempotencyKey = requireTrimmedString(
    input.idempotencyKey,
    500,
    'idempotency key',
  );
  const effectHash = walletAdjustmentEffectHash(effect);
  // #3114 S2b: the payout record joins this transaction. The mode is decided
  // before it starts, so reading the index can never abort the adjustment.
  const payoutRecordsDb = deps.connection.db as unknown as PayoutDualWriteDb;
  const payoutRecordMode = await resolvePayoutRecordDualWrite(payoutRecordsDb);
  let createdId: Types.ObjectId | undefined;
  const session = await deps.connection.startSession();
  let adjustment: { toObject(): Record<string, unknown> } | undefined;
  try {
    await session.withTransaction(async () => {
      adjustment = undefined;
      createdId = undefined;
      // Same per-user serialization point as withdrawal creation: orders this
      // write against every concurrent balance check and against a racing
      // retry of the same command. #4336 (#5199 review M2): a merged account
      // is not locked, so nothing is credited or debited on it.
      const user = await deps.userModel
        .findOneAndUpdate(
          { _id: memberId, ...NOT_MERGED },
          { $inc: { withdraw_lock_seq: 1 } },
          { returnDocument: 'after', session },
        )
        .lean()
        .exec();
      if (!user) {
        // #5384 (#5862 X1): a merge moved this member's adjustments to the
        // kept account, so a key that already paid lives there now. Replay
        // it before the merged 409, or the retry of a credit whose answer
        // was lost reads "nothing was changed" and invites a second grant
        // to the kept account. Only that exact replay (the same key and
        // effect) answers here; any other send keeps the merged 409 it
        // always had, which is final for its key too. A member that was
        // never merged never gets here: its lock matched.
        const owners = await mergedKeyOwners(deps.userModel, memberId, session);
        if (!owners) throw new NotFoundException(`User ${userId} not found`);
        const spent = await deps.walletAdjustmentModel
          .findOne(
            mongoFilter({
              user_id: mongoIn(owners),
              idempotency_key: idempotencyKey,
            }),
          )
          .session(session)
          .exec();
        if (spent?.idempotency_effect_hash !== effectHash) {
          throw mergedAccountRefusal();
        }
        adjustment = spent;
        return;
      }

      const existing = await deps.walletAdjustmentModel
        .findOne(
          mongoFilter({
            user_id: memberId,
            idempotency_key: idempotencyKey,
          }),
        )
        .session(session)
        .exec();
      if (existing) {
        if (existing.idempotency_effect_hash !== effectHash) {
          throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
        }
        adjustment = existing;
        return;
      }

      await input.beforeWrite?.(session);

      // #5862 R-M1: no credit to the acting admin's own member account, read
      // from the row locked above and after the replay, so a key that already
      // paid still answers its first row. A debit (a take-back) goes through.
      if (effect.type === 'credit') {
        assertNotOwnMemberCredit({
          adminEmail: actor.email,
          memberEmail: (user as { email?: unknown }).email,
        });
      }

      // #3504 S0, #5376: a caller that refuses a closed or a disabled account
      // (Create Reward's single give, its list and its later payouts, and
      // "Add extra cashback" refuse both) reads it from the same locked row,
      // after the same replay and caller checks, so a key that already paid
      // still replays. The order is closed, disabled, frozen:
      // anonymizing also sets `disabled`, so asking for the disabled refusal
      // alone still answers an anonymized account as closed.
      if (
        effect.type === 'credit' &&
        (input.refuseClosedAccount === true ||
          input.refuseDisabledAccount === true) &&
        isAccountClosed(user)
      ) {
        throw closedAccountCreditRefusal();
      }

      // #5376: a disabled account (it cannot sign in) takes no credit when
      // the caller asks, after closed and before frozen.
      if (
        effect.type === 'credit' &&
        input.refuseDisabledAccount === true &&
        isAccountDisabled(user)
      ) {
        throw disabledAccountCreditRefusal();
      }

      // #5124: a frozen wallet takes no new credit (decision A on #3504),
      // read from the row locked above so a freeze that raced an earlier read
      // is still seen. Debits, such as a take-back, still go through. It runs
      // after the replay above and the caller's own checks in beforeWrite, so
      // a key that already paid (here or as a conversion) is never answered
      // "Nothing was credited" (review LOW-1 on #5137).
      if (effect.type === 'credit' && isWalletFrozen(user)) {
        throw frozenWalletCreditRefusal();
      }

      const [created] = await deps.walletAdjustmentModel.create(
        [
          {
            ...(input.adjustmentId ? { _id: input.adjustmentId } : {}),
            user_id: memberId,
            type: effect.type,
            amount: effect.amount,
            currency: effect.currency,
            reason: effect.reason,
            ...(effect.reward_kind ? { reward_kind: effect.reward_kind } : {}),
            ...(effect.reference ? { reference: effect.reference } : {}),
            ...(effect.compensation_order
              ? { compensation_order: effect.compensation_order }
              : {}),
            ...(effect.not_for_order === true ? { not_for_order: true } : {}),
            ...(input.scheduledPayout
              ? {
                  scheduled_id: input.scheduledPayout.scheduled_id,
                  pay_at: input.scheduledPayout.pay_at,
                  late: input.scheduledPayout.late,
                }
              : {}),
            admin_id: actor.id,
            admin_name: actor.label,
            idempotency_key: idempotencyKey,
            idempotency_effect_hash: effectHash,
          },
        ],
        { session },
      );
      await deps.adminActivity.appendRequired(
        input.activity(String((created as { _id?: unknown })._id)),
        session,
      );
      adjustment = created;
      createdId = (created as { _id?: Types.ObjectId })._id;
      if (payoutRecordMode === 'apply') {
        await recordPayoutSource(
          payoutRecordsDb,
          { origin: 'walletadjustments', match: { _id: createdId } },
          { mode: 'apply', now: new Date(), session },
        );
      }
    });
  } finally {
    await session.endSession();
  }

  if (!adjustment) {
    throw new ConflictException('Wallet adjustment was not committed');
  }
  // #3114 S2b: the dry run logs after the commit, outside the session.
  if (createdId && payoutRecordMode === 'dry-run') {
    await recordPayoutAfterWrite(
      payoutRecordsDb,
      { origin: 'walletadjustments', match: { _id: createdId } },
      'dry-run',
    );
  }
  return {
    adjustment: adjustment.toObject(),
    created: createdId !== undefined,
  };
}

export async function commitWalletAdjustment(
  deps: WalletAdjustmentWriteDeps,
  input: WalletAdjustmentWriteInput,
): Promise<Record<string, unknown>> {
  return (await commitWalletAdjustmentWithOutcome(deps, input)).adjustment;
}
