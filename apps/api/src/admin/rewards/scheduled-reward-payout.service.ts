import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import type { ClientSession, Connection, Model } from 'mongoose';
import mongoose, { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_ACTIVITY_ACTIONS,
  ADMIN_V2_REWARD_PAY_WITHIN_MS,
  ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS,
  fromMinorUnits,
  type AdminV2RewardScheduleNotGivenCode,
} from '@gogocash/contracts';

import { User } from 'src/user/schemas/user.schema';
import {
  Conversion,
  isRewardConversionIdempotencyIndexReady,
} from 'src/withdraw/schemas/conversion.schema';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  commitWalletAdjustmentWithOutcome,
  walletAdjustmentEffectHash,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import { assertRewardKeyNotReleased } from './reward-key-release';
import { KEY_HELD_BY_CONVERSION, notGivenCodeOf } from './reward-list.service';
import { isRewardScheduleEnabled } from './reward-schedule-switch';
import {
  ScheduledReward,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';
import { RewardKeyRelease } from './schemas/reward-key.schema';

/** How long a worker holds a payout it took; one that dies loses it after this. */
const LEASE_MS = 60_000;
/** The most payouts one tick settles; the rest wait for the next tick. */
const PAYOUTS_PER_TICK = 50;
/**
 * Who Platform activity names for what the worker does. The reward record's
 * Given by stays the admin who scheduled it.
 */
const REWARD_SCHEDULE_ACTOR_ID = 'system:reward-schedule';

type ScheduledRewardRow = ScheduledReward & { _id: Types.ObjectId };
type TickOutcome = 'paid' | 'not_given' | 'failed' | 'retried' | 'skipped';
/** What one tick did, by outcome; logged as counts only, never a member. */
export type ScheduledRewardTickCounts = Record<TickOutcome, number>;

/**
 * Thrown inside the credit's transaction when the payout is no longer this
 * worker's to pay (cancelled, or taken over by another worker): it rolls the
 * credit back, so nothing is paid.
 */
class PayoutNoLongerOurs extends Error {}

/** The key's effect exactly as the reward list hashed it: the same key and hash pay at most once. */
function payoutEffect(payout: ScheduledRewardRow): WalletAdjustmentEffect {
  return {
    type: 'credit',
    amount: fromMinorUnits(payout.amount_minor),
    currency: payout.currency,
    reason: payout.reason,
    reward_kind: payout.reward_kind,
    ...(payout.reference ? { reference: payout.reference } : {}),
    pay_at: payout.pay_at.getTime(),
  };
}

function paidActivity(
  payout: ScheduledRewardRow,
  adjustmentId: string,
  late: boolean,
): AppendActivityInput {
  const amount = fromMinorUnits(payout.amount_minor);
  return {
    actor_type: 'system',
    actor_id: REWARD_SCHEDULE_ACTOR_ID,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.granted,
    entity_type: 'wallet_adjustment',
    entity_id: adjustmentId,
    summary: `Paid ${amount} ${payout.currency} ${payout.reward_kind} scheduled by ${payout.admin_name}`,
    metadata: {
      record: 'wallet_adjustment',
      adjustment_id: adjustmentId,
      user_id: String(payout.user_id),
      reward_kind: payout.reward_kind,
      reason: payout.reason,
      reference: payout.reference ?? null,
      amount,
      currency: payout.currency,
      source: 'reward_schedule',
      scheduled_id: String(payout._id),
      pay_at: payout.pay_at.toISOString(),
      late,
      given_by_id: payout.admin_id,
      given_by: payout.admin_name,
    },
  };
}

function notGivenActivity(
  payout: ScheduledRewardRow,
  code: AdminV2RewardScheduleNotGivenCode,
): AppendActivityInput {
  return {
    actor_type: 'system',
    actor_id: REWARD_SCHEDULE_ACTOR_ID,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.notGiven,
    entity_type: 'scheduled_reward',
    entity_id: String(payout._id),
    summary: `Scheduled reward not given at its time: ${code}`,
    metadata: {
      scheduled_id: String(payout._id),
      user_id: String(payout.user_id),
      code,
      reward_kind: payout.reward_kind,
      amount: fromMinorUnits(payout.amount_minor),
      currency: payout.currency,
      pay_at: payout.pay_at.toISOString(),
      given_by_id: payout.admin_id,
    },
  };
}

/**
 * Why a payout ends `failed`: its tries ran out, or (S2a review INFO-2) the
 * effect rebuilt from its stored fields no longer hashes to its key's hash.
 */
type FailedCause = 'tries' | 'effect_mismatch';

function failedActivity(
  payout: ScheduledRewardRow,
  attempts: number,
  cause: FailedCause,
): AppendActivityInput {
  return {
    actor_type: 'system',
    actor_id: REWARD_SCHEDULE_ACTOR_ID,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.failed,
    entity_type: 'scheduled_reward',
    entity_id: String(payout._id),
    summary:
      cause === 'effect_mismatch'
        ? 'Scheduled reward failed: its stored effect no longer matches its key; it will not pay by itself'
        : `Scheduled reward failed after ${attempts} tries; it will not pay by itself`,
    metadata: {
      scheduled_id: String(payout._id),
      user_id: String(payout.user_id),
      attempts,
      cause,
      reward_kind: payout.reward_kind,
      amount: fromMinorUnits(payout.amount_minor),
      currency: payout.currency,
      pay_at: payout.pay_at.toISOString(),
      given_by_id: payout.admin_id,
    },
  };
}

/**
 * #3504 S2 (BE-12), founder decision A and answer (b), 1 Nov 2026: pays each
 * later payout whose time has come, through the one reward record writer
 * (commitWalletAdjustmentWithOutcome) under the payout's own key and effect,
 * so it pays at most once. A payout is taken with a lease (two workers never
 * hold one at once) and flips `scheduled -> paid` inside the credit's own
 * transaction, so a cancel or another worker that changed it first rolls the
 * credit back. At its time a key another reward already holds is
 * `key_conflict`, then a missing member, a closed account or a frozen wallet
 * (the writer's refusals on the member row it locks): `not_given`, no money,
 * one system row, never tried again. Any other failure is tried again at the
 * next tick, and after the fifth try the payout is `failed`. It pays only
 * while the schedule switch, the reward record switch and the idempotency
 * index are all ready; until then a due payout waits and pays late.
 */
@Injectable()
export class ScheduledRewardPayoutService {
  private readonly logger = new Logger(ScheduledRewardPayoutService.name);

  constructor(
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel: Model<ScheduledReward>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    // #5484 review LOW-3: last and TS-optional so hand-built constructions
    // compile, but required by Nest; missing, a payout fails closed (tried
    // again, then failed), never paid.
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
  ) {}

  /** One tick: settles the payouts due at `now`, oldest first, at most PAYOUTS_PER_TICK. */
  async payDue(now: Date = new Date()): Promise<ScheduledRewardTickCounts> {
    const counts: ScheduledRewardTickCounts = {
      paid: 0,
      not_given: 0,
      failed: 0,
      retried: 0,
      skipped: 0,
    };
    if (
      !isRewardScheduleEnabled() ||
      !isRewardConversionIdempotencyIndexReady()
    ) {
      return counts;
    }
    await ensureScheduledRewardIndexes(this.scheduledRewardModel);
    // S2a review LOW-1: `now` decides which payouts are due. Each lease and
    // each credit's `late` read `now` moved on by the time this tick has run.
    const startedMs = Date.now();
    const clock = () => new Date(now.getTime() + (Date.now() - startedMs));
    const tried: Types.ObjectId[] = [];
    while (tried.length < PAYOUTS_PER_TICK) {
      const payout = await this.claim(now, clock(), tried);
      if (!payout) break;
      tried.push(payout._id);
      try {
        counts[await this.settle(payout, clock)] += 1;
      } catch (error) {
        // S2a review INFO-3: one payout that throws never stops the tick. It
        // keeps its lease until that runs out and a later tick takes it
        // again; every claim counts a try, so after the last it is `failed`.
        this.logger.error({
          event: 'reward_schedule_payout_failed',
          scheduled_id: String(payout._id),
          error: error instanceof Error ? error.name : 'unknown',
        });
        counts.retried += 1;
      }
    }
    return counts;
  }

  /**
   * Takes the oldest payout due at `now` that no worker holds at `at` (the
   * time of this claim), with a fresh lease from `at`, counting the try.
   */
  private async claim(
    now: Date,
    at: Date,
    tried: Types.ObjectId[],
  ): Promise<ScheduledRewardRow | null> {
    return (await this.scheduledRewardModel
      .findOneAndUpdate(
        {
          status: 'scheduled',
          pay_at: mongoose.trusted({ $lte: now }),
          _id: mongoose.trusted({ $nin: tried }),
          $or: [
            { lease_expires_at: mongoose.trusted({ $exists: false }) },
            { lease_expires_at: mongoose.trusted({ $lte: at }) },
          ],
        },
        {
          $set: {
            lease_token: randomUUID(),
            lease_expires_at: new Date(at.getTime() + LEASE_MS),
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after', sort: { pay_at: 1, _id: 1 } },
      )
      .lean()
      .exec()) as unknown as ScheduledRewardRow | null;
  }

  private async settle(
    payout: ScheduledRewardRow,
    clock: () => Date,
  ): Promise<TickOutcome> {
    // Taken more often than the tries allow (workers that died holding it):
    // failed, without another try.
    // S2a review INFO-4(a): that sixth claim tried nothing, so the row counts
    // the tries that ran.
    if (payout.attempts > ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS) {
      return this.failed(
        payout,
        clock(),
        Math.min(payout.attempts, ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS),
      );
    }
    // S2a review INFO-2: the effect rebuilt from the stored fields must hash
    // to the stored hash, or the record would name another effect under this
    // key. Failed, nothing credited; it never pays by itself.
    if (
      walletAdjustmentEffectHash(payoutEffect(payout)) !==
      payout.idempotency_effect_hash
    ) {
      return this.failed(payout, clock(), payout.attempts, 'effect_mismatch');
    }
    // The contract: a key another reward already holds is key_conflict, read
    // before the member checks, and never taken as this payout's record.
    if (await this.keyHeldElsewhere(payout)) {
      return this.notGiven(payout, 'key_conflict', clock());
    }
    const recordId = new Types.ObjectId();
    // S2a review LOW-1: `late` and the paid time read the time of this credit.
    const paidAt = clock();
    const late =
      paidAt.getTime() - payout.pay_at.getTime() >
      ADMIN_V2_REWARD_PAY_WITHIN_MS;
    try {
      const { created } = await commitWalletAdjustmentWithOutcome(
        {
          userModel: this.userModel,
          walletAdjustmentModel: this.walletAdjustmentModel,
          connection: this.connection,
          adminActivity: this.adminActivity,
        },
        {
          userId: String(payout.user_id),
          effect: payoutEffect(payout),
          actor: { id: payout.admin_id, label: payout.admin_name },
          idempotencyKey: payout.idempotency_key,
          adjustmentId: recordId,
          scheduledPayout: {
            scheduled_id: payout._id,
            pay_at: payout.pay_at,
            late,
          },
          refuseClosedAccount: true,
          // #5376: disabled since it was kept, so not given at its time.
          refuseDisabledAccount: true,
          beforeWrite: async (session) => {
            await this.refuseConversionKey(payout, session);
            // #5484 review LOW-3: a key a money approver released never pays
            // on any route. Read after the writer's member lock; the 409 is
            // this payout's not_given key_conflict (notGivenCodeOf). Only
            // the release: a refusal of the same key recorded later for
            // another member does not take this kept payout away.
            await assertRewardKeyNotReleased(
              this.rewardKeyReleaseModel,
              payout.idempotency_key,
              session,
            );
            await this.markPaid(payout, recordId, late, paidAt, session);
          },
          activity: (adjustmentId) => paidActivity(payout, adjustmentId, late),
        },
      );
      // A record under this key and effect was already there: this payout
      // flips to paid only together with its own record, so that one is
      // another writer's. key_conflict, never replayed as this payout's.
      return created ? 'paid' : this.notGiven(payout, 'key_conflict', clock());
    } catch (error) {
      if (error instanceof PayoutNoLongerOurs) return 'skipped';
      const code = notGivenCodeOf(error);
      if (code !== null) return this.notGiven(payout, code, clock());
      return this.afterFailedCredit(payout, recordId, clock);
    }
  }

  /** Any reward record of this member under the payout's key, or any reward conversion under it. */
  private async keyHeldElsewhere(payout: ScheduledRewardRow): Promise<boolean> {
    const record = await this.walletAdjustmentModel
      .findOne(
        { user_id: payout.user_id, idempotency_key: payout.idempotency_key },
        { _id: 1 },
      )
      .lean()
      .exec();
    if (record) return true;
    const conversion = await this.conversionModel
      .findOne({ reward_idempotency_key: payout.idempotency_key }, { _id: 1 })
      .lean()
      .exec();
    return conversion !== null;
  }

  /** A reward conversion that took the key since that read: key_conflict, read in the credit's transaction. */
  private async refuseConversionKey(
    payout: ScheduledRewardRow,
    session: ClientSession,
  ): Promise<void> {
    const held = await this.conversionModel
      .findOne({ reward_idempotency_key: payout.idempotency_key }, { _id: 1 })
      .session(session)
      .lean()
      .exec();
    if (held) {
      throw new ConflictException({
        code: KEY_HELD_BY_CONVERSION,
        message:
          'This key already names a reward conversion. Nothing was credited.',
      });
    }
  }

  /**
   * `scheduled -> paid`, with the record about to be written, inside the
   * credit's transaction and only while this worker still holds the payout.
   * A cancel or another worker that changed it first makes this match
   * nothing, and the throw rolls the credit back.
   */
  private async markPaid(
    payout: ScheduledRewardRow,
    recordId: Types.ObjectId,
    late: boolean,
    now: Date,
    session: ClientSession,
  ): Promise<void> {
    const moved = await this.scheduledRewardModel
      .findOneAndUpdate(
        {
          _id: payout._id,
          status: 'scheduled',
          lease_token: payout.lease_token,
        },
        {
          $set: { status: 'paid', record_id: recordId, late, settled_at: now },
          $unset: { lease_token: 1, lease_expires_at: 1 },
        },
        { session },
      )
      .lean()
      .exec();
    if (!moved) throw new PayoutNoLongerOurs();
  }

  /**
   * Not a refusal, so the commit's result may be unknown: read the payout
   * again before deciding (the contract's rule for `failed`). Paid with this
   * try's record: paid. Still scheduled and held: tried again at the next
   * tick, or `failed` after the last try.
   */
  private async afterFailedCredit(
    payout: ScheduledRewardRow,
    recordId: Types.ObjectId,
    clock: () => Date,
  ): Promise<TickOutcome> {
    const current = (await this.scheduledRewardModel
      .findOne({ _id: payout._id })
      .lean()
      .exec()) as unknown as ScheduledRewardRow | null;
    if (current?.status === 'paid') {
      return String(current.record_id) === String(recordId)
        ? 'paid'
        : 'skipped';
    }
    if (
      current?.status !== 'scheduled' ||
      current.lease_token !== payout.lease_token
    ) {
      return 'skipped';
    }
    if (payout.attempts >= ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS) {
      return this.failed(payout, clock(), payout.attempts);
    }
    await this.scheduledRewardModel
      .updateOne(
        {
          _id: payout._id,
          status: 'scheduled',
          lease_token: payout.lease_token,
        },
        { $unset: { lease_token: 1, lease_expires_at: 1 } },
      )
      .exec();
    return 'retried';
  }

  private async notGiven(
    payout: ScheduledRewardRow,
    code: AdminV2RewardScheduleNotGivenCode,
    now: Date,
  ): Promise<TickOutcome> {
    const closed = await this.closeOut(
      payout,
      { status: 'not_given', not_given_code: code, settled_at: now },
      notGivenActivity(payout, code),
    );
    return closed ? 'not_given' : 'skipped';
  }

  private async failed(
    payout: ScheduledRewardRow,
    now: Date,
    attempts: number,
    cause: FailedCause = 'tries',
  ): Promise<TickOutcome> {
    const closed = await this.closeOut(
      payout,
      { status: 'failed', settled_at: now },
      failedActivity(payout, attempts, cause),
    );
    return closed ? 'failed' : 'skipped';
  }

  /**
   * Moves the payout this worker holds to a final state with its Platform
   * activity row, in one transaction. False when it is no longer this
   * worker's (cancelled, or taken over): then nothing is written.
   */
  private async closeOut(
    payout: ScheduledRewardRow,
    fields: Pick<ScheduledReward, 'status' | 'settled_at'> &
      Partial<Pick<ScheduledReward, 'not_given_code'>>,
    activity: AppendActivityInput,
  ): Promise<boolean> {
    const session = await this.connection.startSession();
    let closed = false;
    try {
      await session.withTransaction(async () => {
        closed = false;
        const moved = await this.scheduledRewardModel
          .findOneAndUpdate(
            {
              _id: payout._id,
              status: 'scheduled',
              lease_token: payout.lease_token,
            },
            {
              $set: fields,
              $unset: { lease_token: 1, lease_expires_at: 1 },
            },
            { session },
          )
          .lean()
          .exec();
        if (!moved) return;
        await this.adminActivity.appendRequired(activity, session);
        closed = true;
      });
    } finally {
      await session.endSession();
    }
    return closed;
  }
}
