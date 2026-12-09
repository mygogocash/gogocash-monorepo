import { Types } from 'mongoose';

import { mapListCheckToWalletTxRows } from '../../../app/src/api/walletTransactions';
import { buildApprovedUserConversionsFilter } from './conversion-user-id.util';
import { heldOrderMongoExclusion } from './held-order-withdrawable';
import { toMemberListCheck } from './member-withdraw';
import { WithdrawService } from './withdraw.service';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

/*
 * #3108 item 4 (founder decision, 30 Oct 2026): while the opt-in switch is on,
 * a held (flagged) order is left out of the withdrawable balance until it is
 * released, and the member reads it as On hold. Unset or any other value keeps
 * the earlier rule. The gate tests read only the captured pipeline; the Mongo
 * clause is proven row by row in held-order-withdrawable.spec.ts.
 */

const FEE = {
  system: 10,
  max_cap: 1000,
  fee_withdraw_thb: 20,
  fee_withdraw_usd: 1,
  minimum_withdraw_thb: 100,
  minimum_withdraw_usd: 5,
};

const USER_ID = new Types.ObjectId();
const BOUGHT = new Date('2026-10-01T03:00:00.000Z');
const OPEN_AT = new Date('2026-10-20T03:00:00.000Z');
const SWITCH = 'HELD_ORDERS_NOT_WITHDRAWABLE_ENABLED';

type Row = Record<string, unknown>;

/** Sets the switch for one case; undefined removes it. */
function setSwitch(value: string | undefined): void {
  if (value === undefined) {
    delete process.env[SWITCH];
  } else {
    process.env[SWITCH] = value;
  }
}

function chain(value: unknown) {
  const lean = jest.fn().mockResolvedValue(value);
  return { lean, sort: jest.fn(() => ({ lean })) };
}

function buildService(rows: Row[]) {
  // No MyCashback link: the GoGoCash balance is the whole subject here.
  const user = { _id: USER_ID, market: 'TH', mycashback_linked_ids: [] };
  const aggregate: jest.Mock = jest.fn(() => {
    const result = Promise.resolve(rows.map((row) => ({ ...row })));
    return Object.assign(result, { exec: () => result });
  });
  const unused = {};
  const service = withStandInWithdrawReads(
    new WithdrawService(
      { findOne: jest.fn().mockResolvedValue(user) } as never, // userModel
      { find: jest.fn(() => chain([])) } as never, // withdrawModel
      {
        findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(FEE) })),
      } as never, // feeRateModel
      unused as never, // offer
      { aggregate, find: jest.fn(() => chain([])) } as never, // conversionModel
      unused as never, // rewardList
      unused as never, // quest
      { find: jest.fn(() => chain([])) } as never, // withdrawMethodModel
      { find: jest.fn(() => chain([])) } as never, // userMyCashbackModel
      unused as never, // withdrawFeeCoupon
      unused as never, // withdrawFeeCouponRedemption
      unused as never, // gogopassBenefitRedemption
      unused as never, // membership
      { find: jest.fn(() => chain([])) } as never, // walletAdjustmentModel
      unused as never, // involveService
      unused as never, // pointService
      unused as never, // connection
      unused as never, // adminActivity
      unused as never, // notifications
      unused as never, // opsAlerts
      unused as never, // revenueCatOptions
      unused as never, // gogopassIndexReadiness
      unused as never, // marketAvailability
    ),
  );
  // No live FX in a unit test: THB converts to itself.
  jest.spyOn(service, 'convertCurrencyUsd').mockImplementation((async (
    _currency: string,
    amount: number,
  ) => ({
    usdAmount: amount,
    exchangeRate: 1,
  })) as never);
  jest.spyOn(service, 'convertCurrencyThb').mockImplementation((async (
    _currency: string,
    amount: number,
  ) => ({
    amount,
    exchangeRate: 1,
  })) as never);
  return { service, aggregate };
}

/** As the member pipeline returns a row: the hold facts under `member_hold`. */
function memberRow(
  id: string,
  status: string,
  payoutNew: number,
  facts: Row = {},
): Row {
  return {
    _id: id,
    conversion_id: id,
    conversion_status: status,
    offer_name: 'Shopee TH - CPS',
    source: 'involve',
    currency: 'THB',
    max_cap: 1000,
    datetime_conversion: BOUGHT,
    createdAt: BOUGHT,
    payout: payoutNew,
    payoutNew,
    member_hold: facts,
  };
}

function rows(): Row[] {
  return [
    memberRow('a-held', 'approved', 40, {
      flagged: true,
      flag_reason: 'missing_merchant_id',
    }),
    memberRow('a-held-paid', 'paid', 5, { flagged: true }),
    memberRow('a-take-back', 'approved', 7, {
      flagged: true,
      partner_reversal_open_at: OPEN_AT,
    }),
    memberRow('a-released', 'approved', 11, {
      flagged: false,
      flag_reason: 'unmatched_attribution',
      hold_release: {
        at: '2026-10-20T03:00:00.000Z',
        by: 'ops-reviewer',
        reason: 'unmatched_attribution',
      },
    }),
    memberRow('a-clean', 'approved', 100),
    memberRow('p-held', 'pending', 9, {
      flagged: true,
      flag_reason: 'ingest_fx_pending',
    }),
  ];
}

/** The last top-level `$project` of the pipeline: the row projection. */
function lastProject(aggregate: jest.Mock): Row {
  const pipeline = aggregate.mock.calls[0][0] as Row[];
  const projects = pipeline.filter((stage) => '$project' in stage);
  return projects[projects.length - 1].$project as Row;
}

function statusesById(list: unknown): Record<string, unknown> {
  return Object.fromEntries(
    (list as Row[]).map((row) => [row._id, row.conversion_status]),
  );
}

function totalsByStatus(result: {
  totalsByStatusAndCurrency: unknown;
}): Record<string, { count: number; totalTHB: number }> {
  const entries = result.totalsByStatusAndCurrency as Array<{
    status: string;
    count: number;
    totalTHB: number;
  }>;
  return Object.fromEntries(
    entries.map((t) => [t.status, { count: t.count, totalTHB: t.totalTHB }]),
  );
}

describe('held (flagged) orders are not withdrawable while the switch is on (#3108 item 4)', () => {
  let previousSwitch: string | undefined;
  let previousCutOver: string | undefined;

  beforeEach(() => {
    previousSwitch = process.env[SWITCH];
    previousCutOver = process.env.PAID_ONLY_WITHDRAW_FROM;
    delete process.env[SWITCH];
    delete process.env.PAID_ONLY_WITHDRAW_FROM;
  });

  afterEach(() => {
    setSwitch(previousSwitch);
    if (previousCutOver === undefined) {
      delete process.env.PAID_ONLY_WITHDRAW_FROM;
    } else {
      process.env.PAID_ONLY_WITHDRAW_FROM = previousCutOver;
    }
    jest.restoreAllMocks();
  });

  describe('the withdraw gate (checkWithdraw)', () => {
    it('given the switch 1 or true > adds the held-order exclusion to both branches of its match', async () => {
      for (const value of ['1', 'true']) {
        setSwitch(value);
        const { service, aggregate } = buildService(rows());

        await service.checkWithdraw(USER_ID.toString());

        const match = aggregate.mock.calls[0][0][0].$match as {
          $or: Array<Record<string, unknown>>;
        };
        expect(match.$or).toHaveLength(2);
        expect(match.$or[0].$nor).toEqual(heldOrderMongoExclusion().$nor);
        expect(match.$or[1].$nor).toEqual(heldOrderMongoExclusion().$nor);
      }
    });

    it('given the switch unset or false > its match is the approved filter exactly, as before', async () => {
      for (const value of [undefined, 'false']) {
        setSwitch(value);
        const { service, aggregate } = buildService(rows());

        await service.checkWithdraw(USER_ID.toString());

        expect(aggregate.mock.calls[0][0][0].$match).toEqual(
          buildApprovedUserConversionsFilter(USER_ID),
        );
      }
    });
  });

  describe('the member wallet list (listCheckWithdrawNew)', () => {
    async function memberList() {
      const built = buildService(rows());
      const result = await built.service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      );
      return { ...built, result };
    }

    it('reads flagged and the take-back marker inside member_hold only, whatever the switch says', async () => {
      const { aggregate } = await memberList();

      const project = lastProject(aggregate);
      expect(project.member_hold).toEqual(
        expect.objectContaining({
          flagged: '$flagged',
          partner_reversal_open_at: '$partner_reversal_open_at',
        }),
      );
      expect(Object.keys(project)).not.toContain('flagged');
      expect(Object.keys(project)).not.toContain('partner_reversal_open_at');
    });

    it('given the switch 1 > sends a held approved or legacy paid order as pending in the rows, buckets and totals (no On hold, owner rule D1), out of the approved total', async () => {
      setSwitch('1');
      const { result } = await memberList();

      expect(statusesById(result.allConversions)).toEqual({
        'a-held': 'pending',
        'a-held-paid': 'pending',
        'a-take-back': 'approved',
        'a-released': 'approved',
        'a-clean': 'approved',
        'p-held': 'pending',
      });
      expect(totalsByStatus(result)).toEqual({
        pending: { count: 3, totalTHB: 54 },
        approved: { count: 3, totalTHB: 118 },
      });
    });

    it('given the switch unset or false > sends every approved order as approved, with the totals as before', async () => {
      for (const value of [undefined, 'false']) {
        setSwitch(value);
        const { result } = await memberList();

        expect(statusesById(result.allConversions)).toEqual({
          'a-held': 'approved',
          'a-held-paid': 'approved',
          'a-take-back': 'approved',
          'a-released': 'approved',
          'a-clean': 'approved',
          'p-held': 'pending',
        });
        expect(totalsByStatus(result)).toEqual({
          approved: { count: 5, totalTHB: 163 },
          pending: { count: 1, totalTHB: 9 },
        });
      }
    });

    it('given the switch 1 > the admin route keeps every stored status', async () => {
      setSwitch('1');
      const { service } = buildService(rows());

      const result = await service.listCheckWithdrawNew(USER_ID.toString());

      expect(statusesById(result.allConversions)).toEqual({
        'a-held': 'approved',
        'a-held-paid': 'paid',
        'a-take-back': 'approved',
        'a-released': 'approved',
        'a-clean': 'approved',
        'p-held': 'pending',
      });
    });

    it('given the switch 1 > the app shows a held order as Pending (no On hold, owner rule D1), and no hold fact leaves the service', async () => {
      setSwitch('1');
      const { result } = await memberList();

      const member = toMemberListCheck(result);
      const wallet = new Map(
        mapListCheckToWalletTxRows(member).map((row) => [row.id, row] as const),
      );
      expect(wallet.get('conv-a-held')).toMatchObject({
        status: 'pending',
        statusLabel: 'Pending',
      });
      expect(wallet.get('conv-a-held-paid')).toMatchObject({
        status: 'pending',
        statusLabel: 'Pending',
      });
      expect(wallet.get('conv-a-clean')).toMatchObject({
        status: 'success',
        statusLabel: 'Success',
      });
      expect(wallet.get('conv-p-held')).toMatchObject({
        status: 'pending',
        statusLabel: 'Pending',
      });
      const json = JSON.stringify(member);
      for (const word of [
        'member_hold',
        '"flagged"',
        'partner_reversal_open_at',
        'missing_merchant_id',
        'ingest_fx_pending',
        'ops-reviewer',
      ]) {
        expect(json).not.toContain(word);
      }
    });
  });
});
