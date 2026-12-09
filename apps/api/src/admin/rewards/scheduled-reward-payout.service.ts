import { Injectable, Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_ACTIVITY_ACTIONS,
  ADMIN_V2_REWARD_PAY_WITHIN_MS,
  ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS,
  fromMinorUnits,
  type AdminV2RewardScheduleNotGivenCode,
} from '@gogocash/contracts';

import { isRewardConversionIdempotencyIndexReady } from 'src/withdraw/schemas/conversion.schema';

import type { AppendActivityInput } from '../activity/admin-activity.service';
import {
  walletAdjustmentEffectHash,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import { notGivenCodeOf } from './reward-list.service';
import { isRewardScheduleEnabled } from './reward-schedule-switch';
import {
  ScheduledPayoutNoLongerOursError,
  ScheduledRewardPayoutPort,
  type ScheduledRewardPayoutRow,
} from './scheduled-reward-payout.port';

/** The most payouts one tick settles; the rest wait for the next tick. */
const PAYOUTS_PER_TICK = 50;
/**
 * Who Platform activity names for what the worker does. The reward record's
 * Given by stays the admin who scheduled it.
 */
const REWARD_SCHEDULE_ACTOR_ID = 'system:reward-schedule';

type TickOutcome = 'paid' | 'not_given' | 'failed' | 'retried' | 'skipped';
/** What one tick did, by outcome; logged as counts only, never a member. */
export type ScheduledRewardTickCounts = Record<TickOutcome, number>;

/** The key's effect exactly as the reward list hashed it: the same key and hash pay at most once. */
function payoutEffect(
  payout: ScheduledRewardPayoutRow,
): WalletAdjustmentEffect {
  return {
    type: 'credit',
    amount: fromMinorUnits(payout.amount_minor),
    currency: payout.currency as WalletAdjustmentEffect['currency'],
    reason: payout.reason,
    reward_kind: payout.reward_kind,
    ...(payout.reference ? { reference: payout.reference } : {}),
    pay_at: payout.pay_at.getTime(),
  };
}

function paidActivity(
  payout: ScheduledRewardPayoutRow,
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
      user_id: payout.user_id,
      reward_kind: payout.reward_kind,
      reason: payout.reason,
      reference: payout.reference ?? null,
      amount,
      currency: payout.currency,
      source: 'reward_schedule',
      scheduled_id: payout.id,
      pay_at: payout.pay_at.toISOString(),
      late,
      given_by_id: payout.admin_id,
      given_by: payout.admin_name,
    },
  };
}

function notGivenActivity(
  payout: ScheduledRewardPayoutRow,
  code: AdminV2RewardScheduleNotGivenCode,
): AppendActivityInput {
  return {
    actor_type: 'system',
    actor_id: REWARD_SCHEDULE_ACTOR_ID,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.notGiven,
    entity_type: 'scheduled_reward',
    entity_id: payout.id,
    summary: `Scheduled reward not given at its time: ${code}`,
    metadata: {
      scheduled_id: payout.id,
      user_id: payout.user_id,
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
  payout: ScheduledRewardPayoutRow,
  attempts: number,
  cause: FailedCause,
): AppendActivityInput {
  return {
    actor_type: 'system',
    actor_id: REWARD_SCHEDULE_ACTOR_ID,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.failed,
    entity_type: 'scheduled_reward',
    entity_id: payout.id,
    summary:
      cause === 'effect_mismatch'
        ? 'Scheduled reward failed: its stored effect no longer matches its key; it will not pay by itself'
        : `Scheduled reward failed after ${attempts} tries; it will not pay by itself`,
    metadata: {
      scheduled_id: payout.id,
      user_id: payout.user_id,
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
 * (`ScheduledRewardPayoutPort.payClaimed`) under the payout's own key and effect,
 * so it pays at most once. A payout is taken with a lease (two workers never
 * hold one at once) and flips `scheduled -> paid` inside the credit's own
 * transaction, so a cancel or another worker that changed it first rolls the
 * credit back.
 */
@Injectable()
export class ScheduledRewardPayoutService {
  private readonly logger = new Logger(ScheduledRewardPayoutService.name);

  constructor(private readonly port: ScheduledRewardPayoutPort) {}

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
    await this.port.ensureIndexes();
    // S2a review LOW-1: `now` decides which payouts are due. Each lease and
    // each credit's `late` read `now` moved on by the time this tick has run.
    const startedMs = Date.now();
    const clock = () => new Date(now.getTime() + (Date.now() - startedMs));
    const tried: string[] = [];
    while (tried.length < PAYOUTS_PER_TICK) {
      const payout = await this.port.claimDue({
        now,
        at: clock(),
        excludeIds: tried,
      });
      if (!payout) break;
      tried.push(payout.id);
      try {
        counts[await this.settle(payout, clock)] += 1;
      } catch (error) {
        // S2a review INFO-3: one payout that throws never stops the tick. It
        // keeps its lease until that runs out and a later tick takes it
        // again; every claim counts a try, so after the last it is `failed`.
        this.logger.error({
          event: 'reward_schedule_payout_failed',
          scheduled_id: payout.id,
          error: error instanceof Error ? error.name : 'unknown',
        });
        counts.retried += 1;
      }
    }
    return counts;
  }

  private async settle(
    payout: ScheduledRewardPayoutRow,
    clock: () => Date,
  ): Promise<TickOutcome> {
    if (payout.attempts > ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS) {
      return this.failed(
        payout,
        clock(),
        Math.min(payout.attempts, ADMIN_V2_REWARD_SCHEDULE_MAX_ATTEMPTS),
      );
    }
    if (
      walletAdjustmentEffectHash(payoutEffect(payout)) !==
      payout.idempotency_effect_hash
    ) {
      return this.failed(payout, clock(), payout.attempts, 'effect_mismatch');
    }
    if (
      await this.port.keyHeldElsewhere({
        userId: payout.user_id,
        idempotencyKey: payout.idempotency_key,
      })
    ) {
      return this.notGiven(payout, 'key_conflict', clock());
    }
    const recordId = new Types.ObjectId().toHexString();
    const paidAt = clock();
    const late =
      paidAt.getTime() - payout.pay_at.getTime() >
      ADMIN_V2_REWARD_PAY_WITHIN_MS;
    try {
      const { created } = await this.port.payClaimed({
        payout,
        recordId,
        late,
        paidAt,
        effect: payoutEffect(payout),
        activity: paidActivity(payout, recordId, late),
      });
      return created ? 'paid' : this.notGiven(payout, 'key_conflict', clock());
    } catch (error) {
      if (error instanceof ScheduledPayoutNoLongerOursError) return 'skipped';
      const code = notGivenCodeOf(error);
      if (code !== null) return this.notGiven(payout, code, clock());
      return this.afterFailedCredit(payout, recordId, clock);
    }
  }

  private async afterFailedCredit(
    payout: ScheduledRewardPayoutRow,
    recordId: string,
    clock: () => Date,
  ): Promise<TickOutcome> {
    const current = await this.port.readAfterFailedCredit(payout.id);
    if (current?.status === 'paid') {
      return current.record_id === recordId ? 'paid' : 'skipped';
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
    if (payout.lease_token) {
      await this.port.releaseLease({
        scheduledId: payout.id,
        leaseToken: payout.lease_token,
      });
    }
    return 'retried';
  }

  private async notGiven(
    payout: ScheduledRewardPayoutRow,
    code: AdminV2RewardScheduleNotGivenCode,
    now: Date,
  ): Promise<TickOutcome> {
    const closed = await this.closeOut(
      payout,
      'not_given',
      now,
      notGivenActivity(payout, code),
      code,
    );
    return closed ? 'not_given' : 'skipped';
  }

  private async failed(
    payout: ScheduledRewardPayoutRow,
    now: Date,
    attempts: number,
    cause: FailedCause = 'tries',
  ): Promise<TickOutcome> {
    const closed = await this.closeOut(
      payout,
      'failed',
      now,
      failedActivity(payout, attempts, cause),
    );
    return closed ? 'failed' : 'skipped';
  }

  private async closeOut(
    payout: ScheduledRewardPayoutRow,
    status: 'not_given' | 'failed',
    settledAt: Date,
    activity: AppendActivityInput,
    notGivenCode?: AdminV2RewardScheduleNotGivenCode,
  ): Promise<boolean> {
    if (!payout.lease_token) return false;
    return this.port.closeOut({
      scheduledId: payout.id,
      leaseToken: payout.lease_token,
      status,
      settledAt,
      notGivenCode,
      activity,
    });
  }
}
