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
import mongoose, { Types } from 'mongoose';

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
  type AdminV2RewardScheduleNotGivenCode,
  type AdminV2RewardRowResult,
} from '@gogocash/contracts';

import {
  MERGED_ACCOUNT_REFUSED_MESSAGE,
  NOT_MERGED,
  refuseIfMerged,
} from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import {
  Conversion,
  isRewardConversionIdempotencyIndexReady,
} from 'src/withdraw/schemas/conversion.schema';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  approvalEmailKey,
  assertNotOwnMemberCredit,
  isOwnMemberCreditRefusal,
  isSameApprovalPerson,
} from '../two-person-approval';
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
  MEMBER_ACCOUNT_DISABLED,
  MEMBER_WALLET_FROZEN,
  closedAccountCreditRefusal,
  disabledAccountCreditRefusal,
  frozenWalletCreditRefusal,
  isAccountClosed,
  isAccountDisabled,
  isWalletFrozen,
} from '../wallets/frozen-wallet-refusal';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
  commitWalletAdjustmentWithOutcome,
  walletAdjustmentEffectHash,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import {
  REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
  REWARD_KEY_RELEASED,
  assertRewardKeyOpen,
  recordRewardKeyRefusal,
} from './reward-key-release';
import { isRewardListEnabled } from './reward-list-switch';
import {
  RewardKeyRefusal,
  RewardKeyRelease,
} from './schemas/reward-key.schema';
import { isRewardScheduleEnabled } from './reward-schedule-switch';
import {
  ScheduledReward,
  ensureScheduledRewardIndexes,
} from './schemas/scheduled-reward.schema';

const REWARD_BATCH_DISABLED = 'REWARD_BATCH_DISABLED';
const REWARD_SCHEDULE_DISABLED = 'REWARD_SCHEDULE_DISABLED';
/** The single give's code for a key a reward conversion holds; here it only ever becomes the row's key_conflict. */
export const KEY_HELD_BY_CONVERSION =
  'REWARD_KEY_ALREADY_GRANTED_AS_CONVERSION';

type RowPlan =
  | {
      kind: 'replayed';
      key: string;
      user: string;
      payAtMs: number | null;
      recordId: string;
    }
  | { kind: 'conflict'; key: string; user: string; payAtMs: number | null }
  /** #5862 review round 1, L-3: a new row to the acting admin's own member account. */
  | { kind: 'own_account'; key: string; user: string; payAtMs: number | null }
  | {
      kind: 'replayed_scheduled';
      key: string;
      user: string;
      payAtMs: number | null;
      scheduledId: string;
      payAt: string;
    }
  | {
      kind: 'new';
      key: string;
      user: string;
      payAtMs: number | null;
      effect: WalletAdjustmentEffect;
      effectHash: string;
      /** Whole minor units, as the contract read the amount text. */
      amountMinor: number;
    };
type NewRowPlan = Extract<RowPlan, { kind: 'new' }>;

/**
 * A writer refusal as the row's not-given code, or a later payout's at its
 * time (ScheduledRewardPayoutService); null when the error is not a refusal.
 * It never answers `failed`: that is only a definite abort, which the caller
 * decides by reading the key again.
 */
export function notGivenCodeOf(
  error: unknown,
): AdminV2RewardScheduleNotGivenCode | null {
  if (error instanceof NotFoundException) return 'member_not_found';
  if (!(error instanceof HttpException)) return null;
  const body = error.getResponse();
  const code =
    typeof body === 'object' && body !== null
      ? (body as { code?: unknown }).code
      : undefined;
  if (code === MEMBER_ACCOUNT_CLOSED) return 'account_closed';
  // #5376: without this the writer's disabled refusal would read as an
  // unknown commit and answer `failed`, which asks for the same key again.
  if (code === MEMBER_ACCOUNT_DISABLED) return 'account_disabled';
  if (code === MEMBER_WALLET_FROZEN) return 'wallet_frozen';
  if (code === KEY_HELD_BY_CONVERSION) return 'key_conflict';
  // #5484: a key a money approver released names that release, and a key
  // recorded as refused for another member names that member's reward,
  // never this one: the row's key_conflict (the contract has no other code).
  if (code === REWARD_KEY_RELEASED) return 'key_conflict';
  if (code === REWARD_KEY_HELD_FOR_ANOTHER_MEMBER) return 'key_conflict';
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

/**
 * A list row's not-given code for a writer refusal: `notGivenCodeOf`, plus
 * the admin's own member account (#5862 review round 1, L-3), which a later
 * payout at its time never meets (it pays with no admin email). Null when
 * the error is not a refusal.
 */
function rowNotGivenCodeOf(error: unknown): AdminV2RewardNotGivenCode | null {
  if (isOwnMemberCreditRefusal(error)) return 'own_account';
  return notGivenCodeOf(error);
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

function scheduledActivity(
  plan: NewRowPlan,
  actor: AdminActor,
  scheduledId: string,
  payAt: Date,
): AppendActivityInput {
  const { effect } = plan;
  return {
    actor_type: 'admin',
    actor_id: actor.id,
    actor_label: actor.label,
    action: ADMIN_V2_REWARD_ACTIVITY_ACTIONS.scheduled,
    entity_type: 'scheduled_reward',
    entity_id: scheduledId,
    summary: `Scheduled ${effect.amount} ${effect.currency} ${effect.reward_kind} for ${payAt.toISOString()}`,
    metadata: {
      scheduled_id: scheduledId,
      user_id: plan.user,
      reward_kind: effect.reward_kind,
      reason: effect.reason,
      reference: effect.reference ?? null,
      amount: effect.amount,
      currency: effect.currency,
      pay_at: payAt.toISOString(),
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
 * is kept as a later payout while REWARD_SCHEDULE_ENABLED is on (#3504 S2).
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
    @InjectModel(ScheduledReward.name)
    private readonly scheduledRewardModel: Model<ScheduledReward>,
    // #5484: the reward key store; see WithdrawService for why these are
    // TS-optional but required by Nest.
    @InjectModel(RewardKeyRefusal.name)
    private readonly rewardKeyRefusalModel?: Model<RewardKeyRefusal>,
    @InjectModel(RewardKeyRelease.name)
    private readonly rewardKeyReleaseModel?: Model<RewardKeyRelease>,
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
    // #5862 R-M1, review round 1 L-3: a new row to the acting admin's own
    // member account is that row's own_account, final for its key; the other
    // rows go on. A replayed row still answers as before.
    await this.markOwnMemberRows(plans, actor);
    const nowMs = now.getTime();
    for (const [index, plan] of plans.entries()) {
      // The window only for a new key: a list sent again answers as before.
      if (plan.kind !== 'new' || plan.payAtMs === null) continue;
      const late = adminV2RewardPayAtWindowProblem(plan.payAtMs, nowMs);
      if (late !== null) {
        throw new BadRequestException(adminV2RewardRowMessage(index, late));
      }
    }
    // #3504 S2: a new row whose pay_at is later than now is a later payout.
    // While REWARD_SCHEDULE_ENABLED is off the whole list is refused and
    // nothing in it is given. A replayed or conflicting row is never checked.
    const later = plans.some(
      (plan) =>
        plan.kind === 'new' && plan.payAtMs !== null && plan.payAtMs > nowMs,
    );
    if (later && !isRewardScheduleEnabled()) {
      throw new ServiceUnavailableException({
        code: REWARD_SCHEDULE_DISABLED,
        message: ADMIN_V2_REWARD_SCHEDULE_OFF_MESSAGE,
      });
    }
    // The payouts' unique { user_id, idempotency_key } index is in place
    // before the first one is kept (the collection is autoIndex: false).
    if (later) await ensureScheduledRewardIndexes(this.scheduledRewardModel);

    const results: AdminV2RewardRowResult[] = [];
    for (const plan of plans) {
      const result = await this.settle(plan, actor, nowMs);
      await this.recordRefusedRow(result, actor);
      results.push(result);
    }
    const counts: AdminV2RewardGiveCounts = {
      paid: 0,
      scheduled: 0,
      not_given: 0,
    };
    for (const result of results) counts[result.outcome] += 1;
    await this.recordList(results, counts, actor);
    return { results, counts };
  }

  /**
   * #5484: after a row's own transaction ended, records a row refused for a
   * reason that is final for its key (closed, disabled, frozen, missing
   * member) so a money approver can later release the key. Never a
   * key_conflict or a failed row, and never throws: the row's answer is
   * unchanged.
   */
  private async recordRefusedRow(
    result: AdminV2RewardRowResult,
    actor: AdminActor,
  ): Promise<void> {
    const code = result.code;
    if (
      result.outcome !== 'not_given' ||
      (code !== 'account_closed' &&
        code !== 'account_disabled' &&
        code !== 'wallet_frozen' &&
        code !== 'member_not_found')
    ) {
      return;
    }
    // The row codes are the record's own words (a merged account is a row's
    // account_closed, as the contract answers it).
    await recordRewardKeyRefusal(this.rewardKeyRefusalModel, {
      code,
      key: result.key,
      user: result.user,
      actor,
      source: 'list',
    });
  }

  /**
   * #5862 R-M1: a new row that names the acting admin's own member account
   * (the same email, as `assertNotOwnMemberCredit` compares it) becomes an
   * `own_account` plan, answered `not_given` with nothing written. Review
   * round 1, L-3: never a refusal of the whole list, since a browser that
   * kept the row's key (a retry with no answer, which it may not drop) would
   * send it again on every Give and have every list refused. Each row's own
   * transaction checks its locked member row again (`commitWalletAdjustment`,
   * `keepPayout`), and that refusal is `own_account` too
   * (`rowNotGivenCodeOf`). An admin with no usable email reads nothing here:
   * a blank never matches.
   */
  private async markOwnMemberRows(
    plans: RowPlan[],
    actor: AdminActor,
  ): Promise<void> {
    if (approvalEmailKey(actor.email) === '') return;
    const ids = [
      ...new Set(
        plans.filter((plan) => plan.kind === 'new').map((plan) => plan.user),
      ),
    ];
    if (ids.length === 0) return;
    const members = (await this.userModel
      .find(
        {
          _id: mongoose.trusted({
            $in: ids.map((id) => new Types.ObjectId(id)),
          }),
        },
        { _id: 1, email: 1 },
      )
      .lean()
      .exec()) as Array<{ _id?: unknown; email?: unknown }>;
    const own = new Set(
      members
        .filter((member) => isSameApprovalPerson(actor.email, member.email))
        .map((member) => String(member._id).toLowerCase()),
    );
    if (own.size === 0) return;
    for (const [index, plan] of plans.entries()) {
      if (plan.kind !== 'new' || !own.has(plan.user)) continue;
      plans[index] = {
        kind: 'own_account',
        key: plan.key,
        user: plan.user,
        payAtMs: plan.payAtMs,
      };
    }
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
    // #3504 S2: a later payout keeps its effect on scheduled_rewards under
    // the same key, so read it first: the contract replays a later payout as
    // `scheduled` with its first scheduled_id, even once it has paid.
    const kept = await this.scheduledRewardModel
      .findOne({ user_id: new Types.ObjectId(user), idempotency_key: row.key })
      .lean()
      .exec();
    if (kept) {
      return kept.idempotency_effect_hash === effectHash
        ? {
            kind: 'replayed_scheduled',
            key: row.key,
            user,
            payAtMs,
            scheduledId: String(kept._id),
            payAt: kept.pay_at.toISOString(),
          }
        : { kind: 'conflict', key: row.key, user, payAtMs };
    }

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
    return {
      kind: 'new',
      key: row.key,
      user,
      payAtMs,
      effect,
      effectHash,
      amountMinor,
    };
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
    nowMs: number,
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
    if (plan.kind === 'replayed_scheduled') {
      return {
        key: plan.key,
        user: plan.user,
        outcome: 'scheduled',
        scheduled_id: plan.scheduledId,
        pay_at: plan.payAt,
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
    if (plan.kind === 'own_account') {
      return {
        key: plan.key,
        user: plan.user,
        outcome: 'not_given',
        code: 'own_account',
        replayed: false,
      };
    }
    // #3504 S2: later than now is a later payout; up to now pays now.
    if (plan.payAtMs !== null && plan.payAtMs > nowMs) {
      return this.scheduleRow(plan, actor, plan.payAtMs);
    }
    return this.payRow(plan, actor);
  }

  private async payRow(
    plan: NewRowPlan,
    actor: AdminActor,
  ): Promise<AdminV2RewardRowResult> {
    const base = { key: plan.key, user: plan.user };
    // S1 review INFO-1: this row's own id, so the read-again below can tell
    // a row this request committed from one another list committed.
    const recordId = new Types.ObjectId();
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
          adjustmentId: recordId,
          refuseClosedAccount: true,
          // #5376: a disabled account is the row's account_disabled.
          refuseDisabledAccount: true,
          beforeWrite: async (session) => {
            // S2a review INFO-1: a later payout another list kept under this
            // key for another effect since the plan read is key_conflict, as
            // keepPayout refuses a record that holds another effect.
            const kept = await this.scheduledRewardModel
              .findOne({
                user_id: new Types.ObjectId(plan.user),
                idempotency_key: plan.key,
              })
              .session(session)
              .lean()
              .exec();
            if (kept && kept.idempotency_effect_hash !== plan.effectHash) {
              throw new ConflictException(
                WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
              );
            }
            if (await this.conversionHoldsKey(plan.key, session)) {
              throw new ConflictException({
                code: KEY_HELD_BY_CONVERSION,
                message:
                  'This key already names a reward conversion. Nothing was credited.',
              });
            }
            // #5484: a released key never pays, nor a key recorded as
            // refused for another member; read after the writer's member
            // lock, the row a racing release also locks.
            await assertRewardKeyOpen(
              {
                releases: this.rewardKeyReleaseModel,
                refusals: this.rewardKeyRefusalModel,
              },
              plan.key,
              plan.user,
              session,
            );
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
      const code = rowNotGivenCodeOf(error);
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
        replayed: String(after._id) !== String(recordId),
      };
    }
  }

  /**
   * #3504 S2: keeps a later payout in its own transaction, as the reward
   * record writer orders its checks: the member lock, the key read again
   * under it, then #5124's member checks on the locked row (closed, then
   * disabled (#5376), then frozen), then the payout and its
   * `reward.scheduled` row. No reward record, no balance change:
   * ScheduledRewardPayoutService pays it at its time.
   */
  private async scheduleRow(
    plan: NewRowPlan,
    actor: AdminActor,
    payAtMs: number,
  ): Promise<AdminV2RewardRowResult> {
    const base = { key: plan.key, user: plan.user };
    const payAt = new Date(payAtMs);
    // This payout's own id, so the read-again below can tell a payout this
    // request kept from one another list kept (S1 review INFO-1).
    const scheduledId = new Types.ObjectId();
    const session = await this.connection.startSession();
    let result: AdminV2RewardRowResult | undefined;
    try {
      await session.withTransaction(async () => {
        result = undefined;
        result = await this.keepPayout(
          plan,
          actor,
          payAt,
          scheduledId,
          session,
        );
      });
    } catch (error) {
      const code = rowNotGivenCodeOf(error);
      if (code !== null) {
        return { ...base, outcome: 'not_given', code, replayed: false };
      }
      // Not a refusal, so the commit's result may be unknown: read the key
      // again before answering (the contract's rule for `failed`).
      const after = await this.scheduledRewardModel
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
        outcome: 'scheduled',
        scheduled_id: String(after._id),
        pay_at: after.pay_at.toISOString(),
        replayed: String(after._id) !== String(scheduledId),
      };
    } finally {
      await session.endSession();
    }
    return (
      result ?? {
        ...base,
        outcome: 'not_given',
        code: 'failed',
        replayed: false,
      }
    );
  }

  /** The body of scheduleRow's transaction. */
  private async keepPayout(
    plan: NewRowPlan,
    actor: AdminActor,
    payAt: Date,
    scheduledId: Types.ObjectId,
    session: ClientSession,
  ): Promise<AdminV2RewardRowResult> {
    const base = { key: plan.key, user: plan.user };
    const memberId = new Types.ObjectId(plan.user);
    // The per-member lock commitWalletAdjustment takes first: it orders this
    // write against a racing list that pays or keeps the same key, and
    // against a freeze. A merged account is not locked (#4336).
    const member = await this.userModel
      .findOneAndUpdate(
        { _id: memberId, ...NOT_MERGED },
        { $inc: { withdraw_lock_seq: 1 } },
        { returnDocument: 'after', session },
      )
      .lean()
      .exec();
    if (!member) {
      await refuseIfMerged(this.userModel, memberId, session);
      throw new NotFoundException(`User ${plan.user} not found`);
    }
    const keptNow = await this.scheduledRewardModel
      .findOne({ user_id: memberId, idempotency_key: plan.key })
      .session(session)
      .lean()
      .exec();
    if (keptNow) {
      if (keptNow.idempotency_effect_hash !== plan.effectHash) {
        throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
      }
      return {
        ...base,
        outcome: 'scheduled',
        scheduled_id: String(keptNow._id),
        pay_at: keptNow.pay_at.toISOString(),
        replayed: true,
      };
    }
    const paidNow = await this.walletAdjustmentModel
      .findOne({ user_id: memberId, idempotency_key: plan.key })
      .session(session)
      .lean()
      .exec();
    if (paidNow) {
      if (paidNow.idempotency_effect_hash !== plan.effectHash) {
        throw new ConflictException(WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE);
      }
      return {
        ...base,
        outcome: 'paid',
        record_id: String(paidNow._id),
        replayed: true,
      };
    }
    if (await this.conversionHoldsKey(plan.key, session)) {
      throw new ConflictException({
        code: KEY_HELD_BY_CONVERSION,
        message:
          'This key already names a reward conversion. Nothing was credited.',
      });
    }
    // #5484: a released key is never kept, nor a key recorded as refused for
    // another member; read under the member lock above.
    await assertRewardKeyOpen(
      {
        releases: this.rewardKeyReleaseModel,
        refusals: this.rewardKeyRefusalModel,
      },
      plan.key,
      memberId,
      session,
    );
    // #5862 R-M1: never kept for the acting admin's own member account.
    assertNotOwnMemberCredit({
      adminEmail: actor.email,
      memberEmail: (member as { email?: unknown }).email,
    });
    // #5124's order on the locked row: closed, then disabled (#5376:
    // anonymizing also sets `disabled`), then frozen.
    if (isAccountClosed(member)) throw closedAccountCreditRefusal();
    if (isAccountDisabled(member)) throw disabledAccountCreditRefusal();
    if (isWalletFrozen(member)) throw frozenWalletCreditRefusal();
    const { effect } = plan;
    await this.scheduledRewardModel.create(
      [
        {
          _id: scheduledId,
          user_id: memberId,
          idempotency_key: plan.key,
          idempotency_effect_hash: plan.effectHash,
          reward_kind: effect.reward_kind,
          reason: effect.reason,
          ...(effect.reference ? { reference: effect.reference } : {}),
          amount_minor: plan.amountMinor,
          currency: effect.currency,
          pay_at: payAt,
          status: 'scheduled',
          admin_id: actor.id,
          admin_name: actor.label,
          attempts: 0,
        },
      ],
      { session },
    );
    await this.adminActivity.appendRequired(
      scheduledActivity(plan, actor, String(scheduledId), payAt),
      session,
    );
    return {
      ...base,
      outcome: 'scheduled',
      scheduled_id: String(scheduledId),
      pay_at: payAt.toISOString(),
      replayed: false,
    };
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
            summary: `Gave a list of ${results.length} rewards: ${counts.paid} paid, ${counts.scheduled} scheduled, ${counts.not_given} not given`,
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
