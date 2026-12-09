import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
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
  type AdminV2RewardScheduleNotGivenCode,
} from '@gogocash/contracts';

import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import { isRewardConversionIdempotencyIndexReady } from 'src/withdraw/schemas/conversion.schema';

import type { AdminActor } from '../activity/admin-activity.actor';
import type { AppendActivityInput } from '../activity/admin-activity.service';
import {
  assertMintingIsHq,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  approvalEmailKey,
  isOwnMemberCreditRefusal,
  isSameApprovalPerson,
} from '../two-person-approval';
import {
  MEMBER_ACCOUNT_CLOSED,
  MEMBER_ACCOUNT_DISABLED,
  MEMBER_WALLET_FROZEN,
} from '../wallets/frozen-wallet-refusal';
import {
  WALLET_ADJUSTMENT_KEY_CONFLICT_MESSAGE,
  walletAdjustmentEffectHash,
  type WalletAdjustmentEffect,
} from '../wallets/wallet-adjustment-command';
import {
  REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
  REWARD_KEY_RELEASED,
} from './reward-key-release';
import { RewardListPort } from './reward-list.port';
import { isRewardListEnabled } from './reward-list-switch';
import { isRewardScheduleEnabled } from './reward-schedule-switch';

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
  if (code === MEMBER_ACCOUNT_DISABLED) return 'account_disabled';
  if (code === MEMBER_WALLET_FROZEN) return 'wallet_frozen';
  if (code === KEY_HELD_BY_CONVERSION) return 'key_conflict';
  if (code === REWARD_KEY_RELEASED) return 'key_conflict';
  if (code === REWARD_KEY_HELD_FOR_ANOTHER_MEMBER) return 'key_conflict';
  if (error instanceof ConflictException) {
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
 * own through `RewardListPort`, in its own transaction, one after another.
 * The checks, their order and every word come from
 * packages/contracts/src/admin-v2-rewards.ts. A row that pays later is kept
 * as a later payout while REWARD_SCHEDULE_ENABLED is on (#3504 S2).
 */
@Injectable()
export class RewardListService {
  constructor(private readonly port: RewardListPort) {}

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

    const plans: RowPlan[] = [];
    for (const row of rows as AdminV2RewardGiveRow[]) {
      plans.push(await this.planRow(row));
    }
    await this.markOwnMemberRows(plans, actor);
    const nowMs = now.getTime();
    for (const [index, plan] of plans.entries()) {
      if (plan.kind !== 'new' || plan.payAtMs === null) continue;
      const late = adminV2RewardPayAtWindowProblem(plan.payAtMs, nowMs);
      if (late !== null) {
        throw new BadRequestException(adminV2RewardRowMessage(index, late));
      }
    }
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
    if (later) await this.port.ensureScheduledIndexes();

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
    await this.port.recordRefusal({
      code,
      key: result.key,
      user: result.user,
      actor,
    });
  }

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
    const members = await this.port.findMemberEmails(ids);
    const own = new Set(
      members
        .filter((member) => isSameApprovalPerson(actor.email, member.email))
        .map((member) => member.id.toLowerCase()),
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

  private async planRow(row: AdminV2RewardGiveRow): Promise<RowPlan> {
    const user = row.user.toLowerCase();
    const reference = row.reference?.trim();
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
    const state = await this.port.readPlanState({
      userId: user,
      idempotencyKey: row.key,
    });
    if (state.kind === 'scheduled') {
      return state.effectHash === effectHash
        ? {
            kind: 'replayed_scheduled',
            key: row.key,
            user,
            payAtMs,
            scheduledId: state.scheduledId,
            payAt: state.payAt.toISOString(),
          }
        : { kind: 'conflict', key: row.key, user, payAtMs };
    }
    if (state.kind === 'adjustment') {
      return state.effectHash === effectHash
        ? {
            kind: 'replayed',
            key: row.key,
            user,
            payAtMs,
            recordId: state.recordId,
          }
        : { kind: 'conflict', key: row.key, user, payAtMs };
    }
    if (state.kind === 'conversion') {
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
    const recordId = new Types.ObjectId().toHexString();
    try {
      const { adjustmentId, created } = await this.port.payRow({
        userId: plan.user,
        idempotencyKey: plan.key,
        effect: plan.effect,
        effectHash: plan.effectHash,
        recordId,
        actor,
        activity: (id) => grantedActivity(plan, actor, id),
      });
      return {
        ...base,
        outcome: 'paid',
        record_id: adjustmentId,
        replayed: !created,
      };
    } catch (error) {
      const code = rowNotGivenCodeOf(error);
      if (code !== null) {
        return { ...base, outcome: 'not_given', code, replayed: false };
      }
      const after = await this.port.readAdjustmentAfterUnknown({
        userId: plan.user,
        idempotencyKey: plan.key,
      });
      if (!after) {
        return {
          ...base,
          outcome: 'not_given',
          code: 'failed',
          replayed: false,
        };
      }
      if (after.effectHash !== plan.effectHash) {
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
        record_id: after.id,
        replayed: after.id !== recordId,
      };
    }
  }

  private async scheduleRow(
    plan: NewRowPlan,
    actor: AdminActor,
    payAtMs: number,
  ): Promise<AdminV2RewardRowResult> {
    const base = { key: plan.key, user: plan.user };
    const payAt = new Date(payAtMs);
    const scheduledId = new Types.ObjectId().toHexString();
    try {
      return await this.port.scheduleRow({
        userId: plan.user,
        idempotencyKey: plan.key,
        effect: plan.effect,
        effectHash: plan.effectHash,
        amountMinor: plan.amountMinor,
        payAt,
        scheduledId,
        actor,
        activity: scheduledActivity(plan, actor, scheduledId, payAt),
      });
    } catch (error) {
      const code = rowNotGivenCodeOf(error);
      if (code !== null) {
        return { ...base, outcome: 'not_given', code, replayed: false };
      }
      const after = await this.port.readScheduledAfterUnknown({
        userId: plan.user,
        idempotencyKey: plan.key,
      });
      if (!after) {
        return {
          ...base,
          outcome: 'not_given',
          code: 'failed',
          replayed: false,
        };
      }
      if (after.effectHash !== plan.effectHash) {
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
        scheduled_id: after.id,
        pay_at: after.payAt.toISOString(),
        replayed: after.id !== scheduledId,
      };
    }
  }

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
    await this.port.recordListActivity({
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
    });
  }
}
