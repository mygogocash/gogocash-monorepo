import type { Types } from 'mongoose';

import { MongoReferralAdapter } from './referral.mongo.adapter';
import type { ReferralPort } from './referral.port';
import {
  type ReferralMemberStep,
  type ReferralMemberStepPort,
  recordReferralMemberStep,
} from './referral-member-step';

/**
 * Carry the funnel from signup to the purchase the inviter is actually paid for.
 *
 * DERIVED, NOT HOOKED. Each of these moments happens in a different module —
 * phone verification in the user service, activation in the affiliate service,
 * approval in the payout worker — and hooking all three would mean three new
 * cross-module dependencies on the funnel, each able to break a money path if
 * it misbehaved. Reading the state instead keeps the funnel entirely downstream
 * of the things it describes, so it cannot affect them.
 *
 * It also repairs the past, which a hook structurally cannot: every friend who
 * converted before any of this existed gets their real journey filled in on the
 * first run.
 *
 * The cost is latency — a step appears on the next run rather than the instant
 * it happens. Nothing is paid by these steps, so that costs nobody anything.
 */

export interface ReferralFriendState {
  phoneVerified?: boolean;
  activated?: boolean;
  conversionApproved?: boolean;
}

/**
 * State to steps.
 *
 * An approved purchase implies an activation, and says so, because the
 * reservation row that recorded the activation carries a TTL: for an older
 * friend the only surviving evidence of going shopping is the thing they
 * bought. Reading the two independently would draw a funnel in which people
 * bought things without ever going shopping — and the drop between those two
 * bars is exactly what the chart exists to show.
 */
export function referralStepsFromState(
  state: ReferralFriendState,
): ReferralMemberStep[] {
  const steps: ReferralMemberStep[] = [];
  if (state.phoneVerified) steps.push('phone_verified');
  if (state.activated || state.conversionApproved) {
    steps.push('first_activation');
  }
  if (state.conversionApproved) steps.push('first_conversion_approved');
  return steps;
}

export interface ReferralStepAdvanceDeps {
  /**
   * #6467 Parts 4, 6 and 7: the converted friends, and each friend's rows,
   * are read, and each friend's steps recorded, through this port. The
   * nightly repair and its script do not pass one yet, so the helper goes
   * through the MongoDB adapter over `visitModel` and `funnelModel`, which
   * sends the same commands.
   */
  referrals?:
    | (Pick<ReferralPort, 'listConvertedMemberIds'> & ReferralMemberStepPort)
    | null;
  visitModel: {
    distinct(
      field: string,
      filter: Record<string, unknown>,
    ): Promise<unknown[]>;
    find(filter: Record<string, unknown>): {
      lean(): { exec(): Promise<Record<string, unknown>[]> };
    };
    updateMany(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<unknown>;
  };
  funnelModel: {
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options?: Record<string, unknown>,
    ): Promise<unknown>;
  };
  /** What this member has actually done, read from the systems that own it. */
  friendState(userId: Types.ObjectId): Promise<ReferralFriendState>;
}

export interface ReferralStepAdvanceInput {
  apply?: boolean;
  now?: Date;
}

export interface ReferralStepAdvanceSummary {
  examined: number;
  /**
   * Steps this run CLAIMED for somebody, not steps it newly wrote.
   *
   * Named for what it is because a re-run reports the same number while
   * changing nothing: the recorder is idempotent, so a step already reached
   * adds nothing to the row and is not counted again in the tally. Calling
   * this "written" would have an operator reading a steady number as steady
   * new activity.
   */
  stepsClaimed: number;
}

export async function advanceReferralMemberSteps(
  deps: ReferralStepAdvanceDeps,
  input: ReferralStepAdvanceInput = {},
): Promise<ReferralStepAdvanceSummary> {
  const apply = input.apply === true;
  const summary: ReferralStepAdvanceSummary = { examined: 0, stepsClaimed: 0 };

  const referrals =
    deps.referrals ??
    MongoReferralAdapter.over({
      funnelModel: deps.funnelModel,
      visitModel: deps.visitModel,
    });

  const friendIds =
    (await referrals.listConvertedMemberIds()) as Types.ObjectId[];

  for (const friendId of friendIds ?? []) {
    if (!friendId) continue;
    summary.examined += 1;

    const steps = referralStepsFromState(await deps.friendState(friendId));
    if (!steps.length) continue;

    summary.stepsClaimed += steps.length;
    if (!apply) continue;

    for (const step of steps) {
      // Idempotent by construction: a step already reached adds nothing to the
      // row and is not counted again in the tally.
      await recordReferralMemberStep(
        {
          funnelModel: deps.funnelModel,
          referrals,
          visitModel: deps.visitModel,
        },
        { now: input.now, step, userId: friendId },
      );
    }
  }

  return summary;
}
