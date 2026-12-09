import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { assertSamePointLedgerEffect } from 'src/point/point-ledger-idempotency';

import type {
  AdDoubleLedgerPort,
  AdDoubleReversalRow,
  AdLedgerRow,
} from './ad-double-ledger.port';
import { AD_REWARD_CONVERSION_ID } from './rewarded-ads-enabled';
import {
  DOUBLE_REWARD_ACTIONS,
  DOUBLEABLE_SOURCE_ACTIONS,
  doubleRewardLedgerKey,
  parseQuestTaskAwardKey,
} from './rewarded-ads-double';

/*
 * #4012: a reversed GoGoQuest task reward takes its rewarded-ad double back in
 * the same operation. The double is reversed with its base reward, so the leak
 * cannot exist the day points become spendable.
 *
 * One reversal per double. The double is one per grant identity across every
 * award epoch, so a task that is reversed and then re-earned cannot be doubled
 * again. That is the conservative choice. For the same reason a reversal takes
 * the double back only when the member's current award is the reversed one, so
 * a replayed reversal of an older epoch never takes back a live epoch's double.
 *
 * The reversal row sits under `ad_double:v1:`, outside every prize-rank range,
 * so reversing a double never moves a member on a leaderboard.
 *
 * The ledger is read and written through `AdDoubleLedgerPort` (#6403
 * Part 14a); its MongoDB adapter names every key through
 * pointLedgerKeyFilter, so the partial unique index on
 * points.idempotency_key serves each lookup and the upsert.
 */

/** A points ledger row as the award read sees it. */
type AwardRow = AdLedgerRow;

export function adDoubleReversalLedgerKey(doubleLedgerKey: string): string {
  return `${doubleLedgerKey}:compensation`;
}

/**
 * The member's current award for a plain quest task: the highest-epoch
 * `quest_task_v2` add row under `{identity}:epoch:`, and whether that epoch was
 * reversed (a `:compensation` row exists for it). Null when there is none. The
 * grant lookup and the reversal both read the award here, so the rules live in
 * one place.
 */
export async function currentQuestTaskAward(input: {
  ledger: Pick<AdDoubleLedgerPort, 'awardRows'>;
  member: Types.ObjectId;
  identity: string;
}): Promise<{
  row: AwardRow;
  ledgerKey: string;
  reversed: boolean;
} | null> {
  const { ledger, member, identity } = input;
  const rows = await ledger.awardRows(member, `${identity}:epoch:`);
  const memberHex = member.toHexString();
  let award: { row: AwardRow; epoch: number } | null = null;
  for (const row of rows) {
    const parsed = parseQuestTaskAwardKey(row.idempotency_key, memberHex);
    if (
      !parsed ||
      parsed.identity !== identity ||
      row.type !== 'add' ||
      row.action !== DOUBLEABLE_SOURCE_ACTIONS.quest_task ||
      row.user_id == null ||
      String(row.user_id) !== memberHex
    ) {
      continue;
    }
    if (!award || parsed.epoch > award.epoch) {
      award = { row, epoch: parsed.epoch };
    }
  }
  if (!award) return null;
  const ledgerKey = award.row.idempotency_key as string;
  const reversed = rows.some(
    (row) => row.idempotency_key === `${ledgerKey}:compensation`,
  );
  return { row: award.row, ledgerKey, reversed };
}

/**
 * Reverses the double of a plain quest task award, when that double exists.
 * The quest service calls it inside its reversal session; the rewarded-ad
 * double calls it when a double is minted after its award was reversed.
 * `created` is true only for the call whose write inserted the reversal row,
 * so a caller logs each reversal once.
 */
export async function reverseQuestTaskAdDouble(input: {
  ledger: Pick<AdDoubleLedgerPort, 'entryByKey' | 'insertReversal'>;
  awardIdentity: string;
  /** The caller's transaction, when the reversal must commit with it. */
  tx?: TransactionToken | null;
}): Promise<{ reversed: boolean; points: number; created: boolean }> {
  const { ledger, awardIdentity } = input;
  const tx = input.tx ?? null;
  const doubleKey = doubleRewardLedgerKey(awardIdentity);
  const double = await ledger.entryByKey(doubleKey, tx);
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
  const expected: AdDoubleReversalRow = {
    user_id: double.user_id,
    conversion_id: AD_REWARD_CONVERSION_ID,
    point: points,
    type: 'remove',
    action: DOUBLE_REWARD_ACTIONS.quest_task,
    idempotency_key: reversalKey,
  };
  // Outside a transaction, a concurrent writer's row is `'exists'` and is
  // read back below. Inside one, the store's duplicate is thrown (the port's
  // rule), for the caller's transaction retry.
  const created = (await ledger.insertReversal(expected, tx)) === 'created';
  const winner = await ledger.entryByKey(reversalKey, tx);
  if (!winner) throw new Error('Ad double reversal produced no ledger row.');
  assertSamePointLedgerEffect(winner, expected);
  return { reversed: true, points, created };
}

/**
 * Reverses the double of a plain quest task only when the member's CURRENT
 * award carries its reversal. The double is one per identity across epochs, so
 * a replayed reversal of an older epoch must not take back a double that a
 * re-earned, live epoch earned.
 */
export async function reverseQuestTaskAdDoubleIfAwardReversed(input: {
  ledger: Pick<
    AdDoubleLedgerPort,
    'awardRows' | 'entryByKey' | 'insertReversal'
  >;
  member: Types.ObjectId;
  identity: string;
}): Promise<{ reversed: boolean; points: number; created: boolean }> {
  const award = await currentQuestTaskAward({
    ledger: input.ledger,
    member: input.member,
    identity: input.identity,
  });
  if (!award?.reversed) return { reversed: false, points: 0, created: false };
  return reverseQuestTaskAdDouble({
    ledger: input.ledger,
    awardIdentity: input.identity,
  });
}
