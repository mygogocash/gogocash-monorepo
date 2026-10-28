import type { ClientSession, Model } from 'mongoose';

import {
  assertSamePointLedgerEffect,
  pointLedgerKeyFilter,
} from 'src/point/point-ledger-idempotency';
import type { Point } from 'src/point/schemas/point.schema';

import { AD_REWARD_CONVERSION_ID } from './rewarded-ads-enabled';
import {
  DOUBLE_REWARD_ACTIONS,
  doubleRewardLedgerKey,
} from './rewarded-ads-double';

/*
 * #4012: a reversed GoGoQuest task reward takes its rewarded-ad double back in
 * the same operation. The double is reversed with its base reward, so the leak
 * cannot exist the day points become spendable.
 *
 * One reversal per double. The double is one per grant identity across every
 * award epoch, so a task that is reversed and then re-earned cannot be doubled
 * again. That is the conservative choice.
 *
 * The reversal row sits under `ad_double:v1:`, outside every prize-rank range,
 * so reversing a double never moves a member on a leaderboard.
 *
 * Every lookup and upsert names its key through pointLedgerKeyFilter, so the
 * partial unique index on points.idempotency_key serves it.
 */

/** The two Point calls the reversal makes. The Point model satisfies it. */
type AdDoubleReversalPointModel = Pick<Model<Point>, 'findOne' | 'updateOne'>;

export function adDoubleReversalLedgerKey(doubleLedgerKey: string): string {
  return `${doubleLedgerKey}:compensation`;
}

/**
 * Reverses the double of a plain quest task award, when that double exists.
 * The quest service calls it inside its reversal session; the rewarded-ad
 * double calls it when a double is minted after its award was reversed.
 * `created` is true only for the call whose write inserted the reversal row,
 * so a caller logs each reversal once.
 */
export async function reverseQuestTaskAdDouble(input: {
  pointModel: AdDoubleReversalPointModel;
  awardIdentity: string;
  session?: ClientSession;
}): Promise<{ reversed: boolean; points: number; created: boolean }> {
  const { pointModel, awardIdentity, session } = input;
  const sessionOption = session ? { session } : undefined;
  const doubleKey = doubleRewardLedgerKey(awardIdentity);
  const double = await pointModel.findOne(
    pointLedgerKeyFilter(doubleKey),
    null,
    sessionOption,
  );
  if (
    !double ||
    double.type !== 'add' ||
    double.action !== DOUBLE_REWARD_ACTIONS.quest_task
  ) {
    return { reversed: false, points: 0, created: false };
  }
  const points = Number(double.point);
  if (!Number.isSafeInteger(points) || points < 1) {
    return { reversed: false, points: 0, created: false };
  }

  const reversalKey = adDoubleReversalLedgerKey(doubleKey);
  const expected = {
    user_id: double.user_id,
    conversion_id: AD_REWARD_CONVERSION_ID,
    point: points,
    type: 'remove',
    action: DOUBLE_REWARD_ACTIONS.quest_task,
    idempotency_key: reversalKey,
  };
  let created = false;
  try {
    const write = await pointModel.updateOne(
      pointLedgerKeyFilter(reversalKey),
      { $setOnInsert: expected },
      { upsert: true, ...(session ? { session } : {}) },
    );
    created = write.upsertedCount > 0 || write.upsertedId != null;
  } catch (error) {
    // Without a session, a concurrent writer's duplicate key is read back below.
    // Inside a transaction a write error aborts it, so the error is rethrown
    // for the caller's transaction retry.
    if (session || (error as { code?: number }).code !== 11000) throw error;
  }
  const winner = await pointModel.findOne(
    pointLedgerKeyFilter(reversalKey),
    null,
    sessionOption,
  );
  if (!winner) throw new Error('Ad double reversal produced no ledger row.');
  assertSamePointLedgerEffect(winner, expected);
  return { reversed: true, points, created };
}
