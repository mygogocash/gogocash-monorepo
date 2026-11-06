import { Types } from 'mongoose';
import { awardReconciledPurchaseConversion } from '../tasks/legacy-purchase-writer';
import { legacyPurchasePointKey } from '../tasks/legacy-reward-identity';
import { planPurchasePayoutStamp } from './purchase-payout-repair';
import {
  classifyOwedPurchase,
  type OwedPurchaseVerdict,
} from './purchase-points-owed';

/*
 * #3100: one verdict per stored purchase, and a proof that the verdict matches
 * what the REAL nightly writer does with the same row. The parity block is the
 * guard against a classifier that only agrees with its own premise.
 */

const NOW = new Date('2026-09-19T00:00:00.000Z');
const RATE = 35;
const MEMBER = '6650a1b2c3d4e5f607182930';
const OTHER = '65b0c0ffee00000000000042';

/** Shaped like `readyConversion` in the writer spec, before any stamp. */
function owed(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: new Types.ObjectId(),
    conversion_id: 42,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: 'provider-42',
    user_id: MEMBER,
    aff_sub1: `user_id:${MEMBER}`,
    currency: 'THB',
    sale_amount: 125.9,
    payout: 100,
    conversion_status: 'approved',
    ...overrides,
  };
}

const RIGHT_KEY = legacyPurchasePointKey(owed());

function payable(verdict: OwedPurchaseVerdict) {
  if ('reason' in verdict)
    throw new Error(`expected payable, got ${verdict.reason}`);
  return verdict;
}

describe('classifyOwedPurchase > verdicts', () => {
  it('given a THB purchase owed its points > then it is payable with floor(sale) points for the member', () => {
    const row = owed();
    expect(classifyOwedPurchase(row, { thbPerUsd: RATE })).toEqual({
      payable: true,
      currency: 'THB',
      pointsDue: 125,
      memberUserId: MEMBER,
      payoutKey: legacyPurchasePointKey(row),
      frozen: false,
    });
  });

  it('given a lowercase currency or none at all > then it is read as THB, the way the writer reads it', () => {
    expect(
      payable(classifyOwedPurchase(owed({ currency: 'thb' }))).currency,
    ).toBe('THB');
    expect(
      payable(classifyOwedPurchase(owed({ currency: undefined }))).currency,
    ).toBe('THB');
  });

  it('given a frozen amount > then it wins over the sale amount, and is flagged frozen', () => {
    expect(
      payable(
        classifyOwedPurchase(
          owed({ legacy_point_amount: 80, sale_amount: 999 }),
        ),
      ),
    ).toMatchObject({ pointsDue: 80, frozen: true });
  });

  it('given a frozen USD amount and no rate > then it is still payable at the frozen figure', () => {
    expect(
      payable(
        classifyOwedPurchase(
          owed({ currency: 'USD', sale_amount: 10, legacy_point_amount: 80 }),
        ),
      ),
    ).toMatchObject({ currency: 'USD', pointsDue: 80, frozen: true });
  });

  it('given a USD purchase and a rate > then it is priced as the writer prices it', () => {
    expect(
      classifyOwedPurchase(owed({ currency: 'USD', sale_amount: 10.9 }), {
        thbPerUsd: RATE,
      }),
    ).toMatchObject({
      payable: true,
      currency: 'USD',
      pointsDue: 381,
      frozen: false,
    });
  });

  it('given a USD purchase and no rate > then it is payable with no points figure, never a made-up rate', () => {
    expect(
      classifyOwedPurchase(owed({ currency: 'USD', sale_amount: 10.9 })),
    ).toMatchObject({ payable: true, currency: 'USD', pointsDue: null });
  });

  it('given a USD purchase below zero and no rate > then the amount is invalid', () => {
    expect(
      classifyOwedPurchase(owed({ currency: 'USD', sale_amount: -1 })),
    ).toEqual({ payable: false, reason: 'invalid_amount' });
  });

  it('given a member named only by aff_sub1 > then it is payable for that member', () => {
    expect(
      payable(classifyOwedPurchase(owed({ user_id: undefined }))).memberUserId,
    ).toBe(MEMBER);
  });
});

describe('classifyOwedPurchase > one refusal per fixture', () => {
  it.each<[string, string, Record<string, unknown>]>([
    ['a purchase already paid', 'paid', { add_point: true }],
    [
      'a GoGoCash reward row by offer name',
      'not_a_purchase',
      { offer_name: 'reward_conversion_quest' },
    ],
    [
      'a quest reward flagged synthetic',
      'not_a_purchase',
      { quest_synthetic_reward: true },
    ],
    [
      'a row a person quarantined',
      'quarantined',
      { legacy_point_reconciliation_status: 'quarantined' },
    ],
    [
      'no conversion id and no provider id',
      'no_conversion_identity',
      { conversion_id: undefined, provider_conversion_id: undefined },
    ],
    [
      'a stamp under another payout key',
      'stale_stamp',
      {
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_payout_key: 'legacy:purchase:conversion:other',
      },
    ],
    [
      'a stamp at another version with the right key',
      'stale_stamp',
      {
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 2,
        legacy_point_payout_key: RIGHT_KEY,
      },
    ],
    [
      'a guest click',
      'guest',
      { user_id: undefined, aff_sub1: 'user_id:guest' },
    ],
    [
      'an aff_sub1 that names nobody',
      'no_member',
      { user_id: undefined, aff_sub1: 'abc' },
    ],
    [
      'a user_id that disagrees with aff_sub1',
      'member_conflict',
      { user_id: MEMBER, aff_sub1: `user_id:${OTHER}` },
    ],
    [
      'a member id that is not 24 hex characters',
      'invalid_member',
      { user_id: 'not-a-member-id', aff_sub1: undefined },
    ],
    [
      'a currency the writer does not pay',
      'unsupported_currency',
      { currency: 'VND' },
    ],
    [
      'an unsupported currency with a valid frozen amount',
      'unsupported_currency',
      { currency: 'VND', legacy_point_amount: 80 },
    ],
    [
      'a frozen amount that is a fraction',
      'invalid_amount',
      { legacy_point_amount: 1.5 },
    ],
    [
      'a frozen amount below zero',
      'invalid_amount',
      { legacy_point_amount: -1 },
    ],
    [
      'a frozen amount that is null',
      'invalid_amount',
      { legacy_point_amount: null },
    ],
    [
      'a frozen amount that is a string',
      'invalid_amount',
      { legacy_point_amount: '120' },
    ],
    ['a THB sale below zero', 'invalid_amount', { sale_amount: -5 }],
  ])('given %s > then it is refused as %s', (_label, reason, overrides) => {
    expect(classifyOwedPurchase(owed(overrides), { thbPerUsd: RATE })).toEqual({
      payable: false,
      reason,
    });
  });
});

/*
 * The real writer runs on the same rows. The repair stamps an unstamped row
 * first, as the nightly job does; a row already at `ready` goes in untouched,
 * because the repair skips it and re-stamping would hide the refusal.
 */
describe('writer parity', () => {
  /** A stateful stand-in for the one model the writer touches (see the writer spec). */
  function fakeModel(state: Record<string, unknown>) {
    return {
      updateOne: jest.fn(
        async (
          filter: Record<string, any>,
          update: { $set: Record<string, unknown> },
        ) => {
          const guard = filter.legacy_point_amount as
            { $exists?: boolean } | undefined;
          if (
            guard &&
            guard.$exists === false &&
            Object.prototype.hasOwnProperty.call(state, 'legacy_point_amount')
          ) {
            return { matchedCount: 0, modifiedCount: 0 };
          }
          Object.assign(state, update.$set);
          return { matchedCount: 1, modifiedCount: 1 };
        },
      ),
      findOne: jest.fn(() => ({ lean: async () => ({ ...state }) })),
    };
  }

  /** The row as the writer receives it after the nightly repair has run on it. */
  function asNightlyWriterSees(row: Record<string, unknown>) {
    if (row.legacy_point_reconciliation_status === 'ready') return { ...row };
    const plan = planPurchasePayoutStamp(row, NOW);
    if ('reason' in plan)
      throw new Error(`repair refused the row: ${plan.reason}`);
    return { ...row, ...plan.update };
  }

  async function award(
    row: Record<string, unknown>,
    pointService: {
      addPointsToUser: jest.Mock;
      hasOtherPurchaseCredit: jest.Mock;
    },
    thbPerUsd: number = RATE,
  ) {
    const state = asNightlyWriterSees(row);
    await awardReconciledPurchaseConversion(state as never, {
      conversionModel: fakeModel(state) as never,
      pointService,
      // #5602: an open member, so the writer pays as the classifier predicts.
      userModel: { findById: () => ({ lean: async () => ({}) }) },
      thbPerUsd,
    });
  }

  it.each<[string, Record<string, unknown>, string | undefined]>([
    ['a THB purchase', owed(), 'purchase_balance_only'],
    [
      'a lowercase currency',
      owed({ currency: 'thb' }),
      'purchase_balance_only',
    ],
    [
      'a frozen amount that beats the sale',
      owed({ legacy_point_amount: 80, sale_amount: 999 }),
      'purchase_balance_only',
    ],
    [
      'a USD purchase with a rate',
      owed({ currency: 'USD', sale_amount: 10.9 }),
      'purchase_balance_only',
    ],
    [
      'a member named only by aff_sub1',
      owed({ user_id: undefined }),
      'purchase_balance_only',
    ],
    [
      'a row already stamped ready with the right key',
      owed({
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_payout_key: RIGHT_KEY,
      }),
      undefined,
    ],
  ])(
    'given %s > then the writer pays what the classifier says',
    async (_label, row, expectedAction) => {
      const verdict = payable(classifyOwedPurchase(row, { thbPerUsd: RATE }));
      const pointService = {
        addPointsToUser: jest.fn(async () => undefined),
        // #3100: nothing in these fixtures is already credited by the retired job.
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      };

      await award(row, pointService);

      expect(pointService.addPointsToUser).toHaveBeenCalledTimes(1);
      expect(pointService.addPointsToUser).toHaveBeenCalledWith(
        verdict.memberUserId,
        verdict.pointsDue,
        row.conversion_id,
        expectedAction,
        verdict.payoutKey,
      );
    },
  );

  it.each<[string, string, Record<string, unknown>]>([
    [
      'a guest click',
      'guest',
      owed({ user_id: undefined, aff_sub1: 'user_id:guest' }),
    ],
    [
      'an aff_sub1 that names nobody',
      'no_member',
      owed({ user_id: undefined, aff_sub1: 'abc' }),
    ],
    [
      'a user_id that disagrees with aff_sub1',
      'member_conflict',
      owed({ user_id: MEMBER, aff_sub1: `user_id:${OTHER}` }),
    ],
    [
      'an unsupported currency',
      'unsupported_currency',
      owed({ currency: 'VND' }),
    ],
    [
      'an unsupported currency with a frozen amount',
      'unsupported_currency',
      owed({ currency: 'VND', legacy_point_amount: 80 }),
    ],
    ['a frozen fraction', 'invalid_amount', owed({ legacy_point_amount: 1.5 })],
    ['a frozen negative', 'invalid_amount', owed({ legacy_point_amount: -1 })],
    ['a frozen null', 'invalid_amount', owed({ legacy_point_amount: null })],
    ['a frozen string', 'invalid_amount', owed({ legacy_point_amount: '120' })],
    ['a THB sale below zero', 'invalid_amount', owed({ sale_amount: -5 })],
    [
      'a stamp under another payout key',
      'stale_stamp',
      owed({
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 1,
        legacy_point_payout_key: 'legacy:purchase:conversion:other',
      }),
    ],
    [
      'a stamp at another version with the right key',
      'stale_stamp',
      owed({
        legacy_point_reconciliation_status: 'ready',
        legacy_point_reconciliation_version: 2,
        legacy_point_payout_key: RIGHT_KEY,
      }),
    ],
  ])(
    'given %s > then the classifier refuses as %s and the writer rejects it, paying nothing',
    async (_label, reason, row) => {
      expect(classifyOwedPurchase(row, { thbPerUsd: RATE })).toEqual({
        payable: false,
        reason,
      });
      const pointService = {
        addPointsToUser: jest.fn(async () => undefined),
        // #3100: nothing in these fixtures is already credited by the retired job.
        hasOtherPurchaseCredit: jest.fn().mockResolvedValue(false),
      };

      await expect(award(row, pointService)).rejects.toThrow();
      expect(pointService.addPointsToUser).not.toHaveBeenCalled();
    },
  );

  it('given a row with no provider id > then the repair cannot even stamp it, and the classifier says so', () => {
    const row = owed({
      conversion_id: undefined,
      provider_conversion_id: undefined,
    });
    expect(() => planPurchasePayoutStamp(row, NOW)).toThrow();
    expect(classifyOwedPurchase(row)).toEqual({
      payable: false,
      reason: 'no_conversion_identity',
    });
  });
});
