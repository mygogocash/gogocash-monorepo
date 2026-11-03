import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';
import { Types } from 'mongoose';

import {
  ADMIN_V2_REWARD_ACTIVITY_ACTIONS,
  ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
  ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
  adminV2RewardAmountMinor,
  adminV2RewardListProblem,
  adminV2RewardPayAtMs,
  adminV2RewardPayAtWindowProblem,
  adminV2RewardRowMessage,
  fromMinorUnits,
  type AdminV2RewardGiveCounts,
  type AdminV2RewardGiveResponse,
  type AdminV2RewardGiveRow,
  type AdminV2RewardNotGivenCode,
  type AdminV2RewardRowResult,
} from '@gogocash/contracts';

import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import {
  Conversion,
  isRewardConversionIdempotencyIndexReady,
} from 'src/withdraw/schemas/conversion.schema';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  AdminActivityService,
  type AppendActivityInput,
} from '../activity/admin-activity.service';
import {
  assertMintingIsHq,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  MEMBER_ACCOUNT_CLOSED,
  MEMBER_WALLET_FROZEN,
} from '../wallets/frozen-wallet-refusal';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
  commitWalletAdjustmentWithOutcome,
  walletAdjustmentEffectHash,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import { isRewardListEnabled } from './reward-list-switch';

const REWARD_BATCH_DISABLED = 'REWARD_BATCH_DISABLED';
const REWARD_SCHEDULE_DISABLED = 'REWARD_SCHEDULE_DISABLED';
/** The single give's code for a key a reward conversion holds; here it only ever becomes the row's key_conflict. */
const KEY_HELD_BY_CONVERSION = 'REWARD_KEY_ALREADY_GRANTED_AS_CONVERSION';

type RowPlan =
  | {
      kind: 'replayed';
      key: string;
      user: string;
      payAtMs: number | null;
      recordId: string;
    }
  | { kind: 'conflict'; key: string; user: string; payAtMs: number | null }
  | {
      kind: 'new';
      key: string;
      user: string;
      payAtMs: number | null;
      effect: WalletAdjustmentEffect;
      effectHash: string;
    };
type NewRowPlan = Extract<RowPlan, { kind: 'new' }>;

/** A writer refusal as the row's not-given code; null when the error is not a refusal. */
function notGivenCodeOf(error: unknown): AdminV2RewardNotGivenCode | null {
  if (error instanceof NotFoundException) return 'member_not_found';
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse();
  const code =
    typeof body === 'object' && body !== null
      ? (body as { code?: unknown }).code
      : undefined;
  if (code === MEMBER_ACCOUNT_CLOSED) return 'account_closed';
  if (code === MEMBER_WALLET_FROZEN) return 'wallet_frozen';
  if (code === KEY_HELD_BY_CONVERSION) return 'key_conflict';
  if (error instanceof ConflictException) {
    // #4336: a merged account is closed for rewards (adminV2RewardAccountClosed).
    if (error.message === MERGED_ACCOUNT_REFUSED_MESSAGE) {
      return 'account_closed';
    }
    if (error.message === WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE) {
      return 'key_conflict';
    }
  }
  return null;
}

function grantedActivity(
  plan: NewRowPlan,
  actor: AdminActor,
  adjustmentId: string,
): AppendActivityInput {
  const { effect } = plan;
  return {
    actor_type: 'admin',
    actor_id: actor.id,
    actor_label: actor.label,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.granted,
    entity_type: 'wallet_adjustment',
    entity_id: adjustmentId,
    summary: `Granted ${effect.amount} ${effect.currency} ${effect.reward_kind}`,
    metadata: {
      record: 'wallet_adjustment',
      adjustment_id: adjustmentId,
      user_id: plan.user,
      reward_kind: effect.reward_kind,
      reason: effect.reason,
      reference: effect.reference ?? null,
      amount: effect.amount,
      currency: effect.currency,
      source: 'reward_list',
    },
  };
}

/**
 * #3504 S1 (BE-12), founder decision A and answers (a) and (b), 1 Nov 2026:
 * give a list of 1 to 50 rewards in one confirmation; each row pays on its
 * own through the one reward record writer (commitWalletAdjustment), in its
 * own transaction, one after another. The checks, their order and every word
 * come from packages/contracts/src/admin-v2-rewards.ts. A row that pays later
 * is refused until S2 builds the schedule.
 */
@Injectable()
export class RewardListService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
  ) {}

  async give(
    rows: unknown,
    actor: AdminActor,
    access: AdminGeoAccess,
    now: Date = new Date(),
  ): Promise<AdminV2RewardGiveResponse> {
    if (!isRewardListEnabled()) {
      throw new ServiceUnavailableException({
        code: REWARD_BATCH_DISABLED,
        message: ADMIN_V2_REWARD_LIST_OFF_MESSAGE,
      });
    }
    if (!isRewardConversionIdempotencyIndexReady()) {
      throw new ServiceUnavailableException({
        code: 'REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY',
        message:
          'Reward grants are disabled until their idempotency index is audited and verified.',
      });
    }
    assertMintingIsHq(access);
    const problem = adminV2RewardListProblem(rows);
    if (problem) {
      throw new BadRequestException(
        problem.code === null
          ? problem.message
          : { code: problem.code, message: problem.message },
      );
    }

    // Every row is well formed. Plan them all before anything is written.
    const plans: RowPlan[] = [];
    for (const row of rows as AdminV2RewardGiveRow[]) {
      plans.push(await this.planRow(row));
    }
    const nowMs = now.getTime();
    for (const [index, plan] of plans.entries()) {
      // The window only for a new key: a list sent again answers as before.
      if (plan.kind !== 'new' || plan.payAtMs === null) continue;
      const late = adminV2RewardPayAtWindowProblem(plan.payAtMs, nowMs);
      if (late !== null) {
        throw new BadRequestException(adminV2RewardRowMessage(index, late));
      }
    }
    // #3504 S2 reads REWARD_SCHEDULE_ENABLED here. Until then a new row that
    // pays later is always refused, and nothing in the list is given.
    if (
      plans.some(
        (plan) =>
          plan.kind === 'new' && plan.payAtMs !== null && plan.payAtMs > nowMs,
      )
    ) {
      throw new ServiceUnavailableException({
        code: REWARD_SCHEDULE_DISABLED,
        message: ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
      });
    }

    const results: AdminV2RewardRowResult[] = [];
    for (const plan of plans) results.push(await this.settle(plan, actor));
    const counts: AdminV2RewardGiveCounts = {
      paid: 0,
      scheduled: 0,
      not_given: 0,
    };
    for (const result of results) counts[result.outcome] += 1;
    await this.recordList(results, counts, actor);
    return { results, counts };
  }

  /** Reads what the key already names; writes nothing. */
  private async planRow(row: AdminV2RewardGiveRow): Promise<RowPlan> {
    const user = row.user.toLowerCase();
    const reference = row.reference?.trim();
    // adminV2RewardListProblem read both already, so neither is null here.
    const amountMinor = adminV2RewardAmountMinor(row.amount) ?? 0;
    const payAtMs =
      row.pay_at === undefined ? null : adminV2RewardPayAtMs(row.pay_at);
    const effect: WalletAdjustmentEffect = {
      type: 'credit',
      amount: fromMinorUnits(amountMinor),
      currency: row.currency,
      reason: row.reason.trim(),
      reward_kind: row.reward_kind,
      ...(reference ? { reference } : {}),
      pay_at: payAtMs,
    };
    const effectHash = walletAdjustmentEffectHash(effect);
    const held = await this.walletAdjustmentModel
      .findOne({ user_id: new Types.ObjectId(user), idempotency_key: row.key })
      .lean()
      .exec();
    if (held) {
      return held.idempotency_effect_hash === effectHash
        ? {
            kind: 'replayed',
            key: row.key,
            user,
            payAtMs,
            recordId: String(held._id),
          }
        : { kind: 'conflict', key: row.key, user, payAtMs };
    }
    if (await this.conversionHoldsKey(row.key)) {
      return { kind: 'conflict', key: row.key, user, payAtMs };
    }
    return { kind: 'new', key: row.key, user, payAtMs, effect, effectHash };
  }

  /** Any reward conversion (single give or quest prize, any member) under this key. */
  private async conversionHoldsKey(
    key: string,
    session?: ClientSession,
  ): Promise<boolean> {
    const query = this.conversionModel.findOne(
      { reward_idempotency_key: key },
      { _id: 1 },
    );
    if (session) query.session(session);
    return (await query.lean().exec()) !== null;
  }

  private async settle(
    plan: RowPlan,
    actor: AdminActor,
  ): Promise<AdminV2RewardRowResult> {
    if (plan.kind === 'replayed') {
      return {
        key: plan.key,
        user: plan.user,
        outcome: 'paid',
        record_id: plan.recordId,
        replayed: true,
      };
    }
    if (plan.kind === 'conflict') {
      return {
        key: plan.key,
        user: plan.user,
        outcome: 'not_given',
        code: 'key_conflict',
        replayed: false,
      };
    }
    return this.payRow(plan, actor);
  }

  private async payRow(
    plan: NewRowPlan,
    actor: AdminActor,
  ): Promise<AdminV2RewardRowResult> {
    const base = { key: plan.key, user: plan.user };
    try {
      const { adjustment, created } = await commitWalletAdjustmentWithOutcome(
        {
          userModel: this.userModel,
          walletAdjustmentModel: this.walletAdjustmentModel,
          connection: this.connection,
          adminActivity: this.adminActivity,
        },
        {
          userId: plan.user,
          effect: plan.effect,
          actor,
          idempotencyKey: plan.key,
          refuseClosedAccount: true,
          beforeWrite: async (session) => {
            if (await this.conversionHoldsKey(plan.key, session)) {
              throw new ConflictException({
                code: KEY_HELD_BY_CONVERSION,
                message:
                  'This key already names a reward conversion. Nothing was credited.',
              });
            }
          },
          activity: (adjustmentId) =>
            grantedActivity(plan, actor, adjustmentId),
        },
      );
      return {
        ...base,
        outcome: 'paid',
        record_id: String(adjustment._id),
        replayed: !created,
      };
    } catch (error) {
      const code = notGivenCodeOf(error);
      if (code !== null) {
        return { ...base, outcome: 'not_given', code, replayed: false };
      }
      // Not a refusal, so the commit's result may be unknown: read the key
      // again before answering (the contract's rule for `failed`).
      const after = await this.walletAdjustmentModel
        .findOne({
          user_id: new Types.ObjectId(plan.user),
          idempotency_key: plan.key,
        })
        .lean()
        .exec();
      if (!after) {
        return {
          ...base,
          outcome: 'not_given',
          code: 'failed',
          replayed: false,
        };
      }
      if (after.idempotency_effect_hash !== plan.effectHash) {
        return {
          ...base,
          outcome: 'not_given',
          code: 'key_conflict',
          replayed: false,
        };
      }
      return {
        ...base,
        outcome: 'paid',
        record_id: String(after._id),
        replayed: false,
      };
    }
  }

  /** One `reward.list_given` row per answered list, in its own transaction. */
  private async recordList(
    results: AdminV2RewardRowResult[],
    counts: AdminV2RewardGiveCounts,
    actor: AdminActor,
  ): Promise<void> {
    const notGivenCodes: Record<string, number> = {};
    for (const result of results) {
      if (result.code !== undefined) {
        notGivenCodes[result.code] = (notGivenCodes[result.code] ?? 0) + 1;
      }
    }
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.listGiven,
            entity_type: 'reward_list',
            summary: `Gave a list of ${results.length} rewards: ${counts.paid} paid, ${counts.not_given} not given`,
            metadata: {
              rows: results.length,
              paid: counts.paid,
              scheduled: counts.scheduled,
              not_given: counts.not_given,
              replayed: results.filter((result) => result.replayed).length,
              not_given_codes: notGivenCodes,
            },
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }
}
