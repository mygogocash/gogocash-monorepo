import { Types } from 'mongoose';

import { configureFxRatePersistence } from 'src/fx/fx-rate-persistence';
import {
  resetFxRatesCacheForTests,
  settleFxRefreshesForTests,
} from 'src/utils/helper';

import { toMemberListCheck } from './member-withdraw';
import { WithdrawService } from './withdraw.service';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

/**
 * #3483 step 4: the member page's All conversions shows every reward —
 * new reward records, old "Add extra cashback" credits and old
 * `reward_conversion_quest` conversions — with a type and the line
 * "reason · given by <admin>". Admin route only: the customer `list-check`
 * response must not change, and nothing may be counted twice.
 */

const TABLES: Record<string, Record<string, number>> = {
  THB: { THB: 1, USD: 0.02791 },
  USD: { USD: 1, THB: 35.837 },
};
const FEE = {
  system: 10,
  max_cap: 1000,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
  minimum_withdraw_thb: 100,
  minimum_withdraw_usd: 5,
};
const USER_ID = new Types.ObjectId();
const QUEST_ID = new Types.ObjectId().toHexString();

const SHOP_CONVERSION = {
  _id: new Types.ObjectId(),
  conversion_id: 9101,
  conversion_status: 'approved',
  currency: 'THB',
  payout: 400,
  payoutNew: 360,
  max_cap: 1000,
  offer_name: 'Shop',
  adv_sub1: '',
  adv_sub3: '',
  datetime_conversion: new Date('2026-09-01T00:00:00Z'),
};
const QUEST_REWARD_CONVERSION = {
  _id: new Types.ObjectId(),
  conversion_id: 9102,
  conversion_status: 'approved',
  currency: 'THB',
  payout: 46.36,
  payoutNew: 46.36,
  max_cap: 1000,
  offer_name: 'reward_conversion_quest',
  adv_sub1: 'Quest 202609 winner',
  adv_sub2: 'Quest 202609 winner',
  adv_sub3: QUEST_ID,
  datetime_conversion: new Date('2026-09-05T00:00:00Z'),
};

type Adjustment = Record<string, unknown>;

const NEW_RECORD: Adjustment = {
  _id: new Types.ObjectId(),
  type: 'credit',
  amount: 50,
  currency: 'THB',
  reward_kind: 'compensation',
  reason: 'Order not tracked',
  reference: 'Shopee #EXAMPLE123',
  admin_name: 'Admin A',
  createdAt: new Date('2026-10-14T03:00:00Z'),
};
const LEGACY_GIVEAWAY: Adjustment = {
  _id: new Types.ObjectId(),
  type: 'credit',
  amount: 20,
  currency: 'THB',
  reason: 'Giveaway',
  admin_name: 'Admin B',
  createdAt: new Date('2026-09-10T03:00:00Z'),
};
const LEGACY_OTHERS: Adjustment = {
  _id: new Types.ObjectId(),
  type: 'credit',
  amount: 5,
  currency: 'THB',
  reason: 'Birthday surprise',
  admin_name: 'Admin C',
  createdAt: new Date('2026-08-10T03:00:00Z'),
};
const DEBIT: Adjustment = {
  _id: new Types.ObjectId(),
  type: 'debit',
  amount: 3,
  currency: 'THB',
  reason: 'Correction',
  admin_name: 'Admin D',
  createdAt: new Date('2026-09-20T03:00:00Z'),
};

function buildService(
  adjustments: Adjustment[],
  conversions: Record<string, unknown>[] = [
    SHOP_CONVERSION,
    QUEST_REWARD_CONVERSION,
  ],
) {
  const user = { _id: USER_ID, market: 'TH', mycashback_linked_ids: [] };
  const rows = (value: unknown[]) => {
    const lean = jest.fn().mockResolvedValue(value);
    return { lean, sort: jest.fn(() => ({ lean })) };
  };
  const conversionModel = {
    aggregate: jest.fn(() => {
      const result = Promise.resolve(
        [...conversions]
          .sort(
            (a, b) =>
              (b.datetime_conversion as Date).getTime() -
              (a.datetime_conversion as Date).getTime(),
          )
          .map((row) => ({ ...row })),
      );
      return Object.assign(result, { exec: () => result });
    }),
  };
  const adminActivity = {
    actorLabelsFor: jest.fn(
      async ({ entity_ids }: { entity_ids: string[] }) =>
        new Map(
          entity_ids
            .filter((id) => id === String(QUEST_REWARD_CONVERSION._id))
            .map((id) => [id, 'Quest Ops']),
        ),
    ),
  };
  const unused = {};
  const service = withStandInWithdrawReads(
    new WithdrawService(
      { findOne: jest.fn().mockResolvedValue(user) } as never,
      { find: jest.fn(() => rows([])) } as never,
      {
        findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(FEE) })),
      } as never,
      unused as never,
      conversionModel as never,
      unused as never,
      unused as never,
      { find: jest.fn(() => rows([])) } as never,
      { find: jest.fn(() => rows([])) } as never,
      unused as never,
      unused as never,
      unused as never,
      unused as never,
      { find: jest.fn(() => rows(adjustments)) } as never,
      unused as never,
      unused as never,
      unused as never,
      adminActivity as never,
      unused as never,
      unused as never,
      unused as never,
      unused as never,
      unused as never,
    ),
  );
  return { service, adminActivity };
}

type ListResult = Record<string, unknown> & {
  allConversions: Array<Record<string, unknown>>;
};

describe('list-check reward rows (#3483)', () => {
  beforeEach(() => {
    resetFxRatesCacheForTests();
    configureFxRatePersistence(null);
    jest.spyOn(global, 'fetch').mockImplementation(((url: string) => {
      const rates = TABLES[String(url).split('/').pop() ?? ''];
      return rates
        ? Promise.resolve({ ok: true, json: async () => ({ rates }) })
        : Promise.reject(new Error('no table'));
    }) as never);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await settleFxRefreshesForTests();
    jest.restoreAllMocks();
    configureFxRatePersistence(null);
    resetFxRatesCacheForTests();
  });

  const ADJUSTMENTS = [NEW_RECORD, LEGACY_GIVEAWAY, LEGACY_OTHERS, DEBIT];

  it('admin list marks every reward with type, reason, reference, given by and given at, newest first', async () => {
    const { service } = buildService(ADJUSTMENTS);

    const list = (await service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as unknown as ListResult;

    const rewards = list.allConversions.filter(
      (row) => row.row_kind === 'reward',
    );
    expect(
      rewards.map((row) => ({
        reward_kind: row.reward_kind,
        reason: row.reason,
        reference: row.reference,
        given_by: row.given_by,
        payout: row.payout,
      })),
    ).toEqual([
      {
        reward_kind: 'compensation',
        reason: 'Order not tracked',
        reference: 'Shopee #EXAMPLE123',
        given_by: 'Admin A',
        payout: 50,
      },
      {
        reward_kind: 'giveaway',
        reason: 'Giveaway',
        reference: null,
        given_by: 'Admin B',
        payout: 20,
      },
      {
        reward_kind: 'prize',
        reason: 'Quest 202609 winner',
        reference: null,
        given_by: 'Quest Ops',
        payout: 46.36,
      },
      {
        reward_kind: null,
        reason: 'Birthday surprise',
        reference: null,
        given_by: 'Admin C',
        payout: 5,
      },
    ]);
    expect(rewards.every((row) => row.given_at)).toBe(true);
    // The debit is not a reward; the shop order is not a reward.
    expect(list.allConversions).toHaveLength(5);
    const dates = list.allConversions.map((row) =>
      new Date(row.datetime_conversion as Date).getTime(),
    );
    expect(dates).toEqual([...dates].sort((a, b) => b - a));
  });

  it('counts nothing twice: reward records stay out of the status totals and in the adjustment sum', async () => {
    const without = buildService([]).service;
    const withRecord = buildService([NEW_RECORD]).service;

    const before = (await without.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as unknown as ListResult & {
      totalsByStatusAndCurrency: Array<{ status: string; totalTHB: number }>;
      walletAdjustmentSumThb: { netAmount: number };
    };
    const after = (await withRecord.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as typeof before;

    expect(after.totalsByStatusAndCurrency).toEqual(
      before.totalsByStatusAndCurrency,
    );
    expect(
      after.walletAdjustmentSumThb.netAmount -
        before.walletAdjustmentSumThb.netAmount,
    ).toBe(50);
  });

  it('check-admin rises by exactly the granted amount for one reward record', async () => {
    const before = await buildService([]).service.checkWithdraw(
      USER_ID.toString(),
    );
    const after = await buildService([NEW_RECORD]).service.checkWithdraw(
      USER_ID.toString(),
    );
    expect(after.netAmountTHB - before.netAmountTHB).toBeCloseTo(50, 10);
  });

  it('check-admin rises by exactly the granted amount for one reward conversion (switch off)', async () => {
    const before = await buildService(
      [],
      [SHOP_CONVERSION],
    ).service.checkWithdraw(USER_ID.toString());
    const grant = { ...QUEST_REWARD_CONVERSION, payout: 50, payoutNew: 50 };
    const after = await buildService(
      [],
      [SHOP_CONVERSION, grant],
    ).service.checkWithdraw(USER_ID.toString());
    expect(after.netAmountTHB - before.netAmountTHB).toBeCloseTo(50, 10);
  });

  it('leaves the customer list-check response unchanged', async () => {
    const legacy = buildService([
      { ...NEW_RECORD, reward_kind: undefined, reference: undefined },
      LEGACY_GIVEAWAY,
      LEGACY_OTHERS,
      DEBIT,
    ]).service;
    const withRecords = buildService(ADJUSTMENTS);

    const customer = JSON.stringify(
      toMemberListCheck(
        await withRecords.service.listCheckWithdrawNew(USER_ID.toString()),
      ),
    );
    const baseline = JSON.stringify(
      toMemberListCheck(await legacy.listCheckWithdrawNew(USER_ID.toString())),
    );

    expect(customer).toBe(baseline);
    expect(customer).not.toMatch(
      /row_kind|reward_kind|given_by|given_at|Admin A|Quest Ops|Shopee/,
    );
    expect(withRecords.adminActivity.actorLabelsFor).not.toHaveBeenCalled();
  });
});
