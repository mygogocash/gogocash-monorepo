import { Types } from 'mongoose';

import { confirmedAfterCutoverMongoMatch } from 'src/common/confirmed-conversion';

import { buildApprovedUserConversionsFilter } from './conversion-user-id.util';
import { WithdrawService } from './withdraw.service';
import { withStandInWithdrawReads } from './testing/stand-in-withdraw-reads';

/*
 * #3107 D3: from PAID_ONLY_WITHDRAW_FROM, an Involve order approved at or after
 * the cut-over counts toward the withdraw gate and the member wallet only once
 * the partner has paid. Unset keeps today's filter and today's wallet exactly.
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
const FROM = new Date('2026-11-09T17:00:00.000Z'); // 2026-11-10 00:00 Asia/Bangkok
const BEFORE = new Date('2026-11-01T03:00:00.000Z');
const AFTER = new Date('2026-11-20T03:00:00.000Z');

type Row = Record<string, unknown>;

/** The facts the member projection keeps. A field the row lacks is omitted, as Mongo does. */
const PROJECTED_FACTS = [
  'conversion_status',
  'source',
  'offer_name',
  'quest_synthetic_reward',
  'datetime_conversion',
  'partner_status',
  'partner_paid_at',
  'partner_approved_at',
] as const;

const EXPECTED_PROJECTION = {
  conversion_status: '$conversion_status',
  source: '$source',
  offer_name: '$offer_name',
  quest_synthetic_reward: '$quest_synthetic_reward',
  datetime_conversion: '$datetime_conversion',
  partner_status: '$partner_status',
  partner_paid_at: '$partner_paid_at',
  partner_approved_at: '$partner_approved_at',
  partner_reversal_open_at: '$partner_reversal_open_at',
};

function projectedFacts(row: Row): Row {
  return Object.fromEntries(
    PROJECTED_FACTS.filter((field) => row[field] !== undefined).map((field) => [
      field,
      row[field],
    ]),
  );
}

const base = {
  currency: 'THB',
  offer_name: 'Shopee TH - CPS',
  source: 'involve',
  max_cap: 1000,
  conversion_status: 'approved',
  datetime_conversion: BEFORE,
  createdAt: BEFORE,
};

/** Involve, approved after the cut-over, not paid: the order that must wait. */
const awaiting = {
  ...base,
  _id: 'awaiting',
  conversion_id: 'awaiting',
  partner_approved_at: AFTER,
  payout: 40,
  payoutNew: 40,
};
/** Involve, approved and paid after the cut-over: counts. */
const paid = {
  ...base,
  _id: 'paid',
  conversion_id: 'paid',
  partner_approved_at: AFTER,
  partner_paid_at: AFTER,
  payout: 100,
  payoutNew: 100,
};
/** Involve, approved before the cut-over (no stamp, bought before): counts. */
const grandfathered = {
  ...base,
  _id: 'grandfathered',
  conversion_id: 'grandfathered',
  payout: 7,
  payoutNew: 7,
};
/** AccessTrade, approved after the cut-over, not paid: keeps today's rule. */
const accesstrade = {
  ...base,
  _id: 'accesstrade',
  conversion_id: 'accesstrade',
  source: 'accesstrade',
  partner_status: 'success',
  partner_approved_at: AFTER,
  datetime_conversion: AFTER,
  payout: 5,
  payoutNew: 5,
};
/** Involve, still pending: Pending with or without the cut-over. */
const open = {
  ...base,
  _id: 'open',
  conversion_id: 'open',
  conversion_status: 'pending',
  payout: 9,
  payoutNew: 9,
};
/** Involve, rejected after the cut-over: Rejected on the member route, never Pending. */
const declined = {
  ...base,
  _id: 'declined',
  conversion_id: 'declined',
  conversion_status: 'rejected',
  partner_approved_at: AFTER,
  datetime_conversion: AFTER,
  payout: 3,
  payoutNew: 3,
};

const ROWS: Row[] = [
  awaiting,
  paid,
  grandfathered,
  accesstrade,
  open,
  declined,
].map((row) => ({ ...row, member_paid_only: projectedFacts(row) }));

/** The same orders as the admin pipeline returns them: facts under `admin_paid_only`. */
const ADMIN_ROWS: Row[] = [
  awaiting,
  paid,
  grandfathered,
  accesstrade,
  open,
  declined,
].map((row) => ({ ...row, admin_paid_only: projectedFacts(row) }));

/** Ids of the rows the admin read marked as waiting for the partner's payment. */
function markedIds(rows: unknown): unknown[] {
  return (rows as Row[])
    .filter((row) => row.awaiting_partner_payment === true)
    .map((row) => row._id);
}

// The gate tests read only the captured pipeline. A larger `paid` payout keeps
// the withdrawal minimum (FEE.minimum_withdraw_thb: 100) out of the way.
const GATE_ROWS: Row[] = ROWS.map((row) =>
  row._id === 'paid' ? { ...row, payout: 1000, payoutNew: 1000 } : row,
);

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
  const userModel = { findOne: jest.fn().mockResolvedValue(user) };
  const feeRateModel = {
    findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(FEE) })),
  };
  const unused = {};
  const find: jest.Mock = jest.fn(() => chain([]));
  const service = withStandInWithdrawReads(
    new WithdrawService(
      userModel as never,
      { find: jest.fn(() => chain([])) } as never, // withdrawModel
      feeRateModel as never,
      unused as never, // offer
      { aggregate, find } as never, // conversionModel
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
  return { service, aggregate, find };
}

/** The part of the member wallet read these tests assert on. */
type WalletList = {
  allConversions: Row[];
  data: Record<string, { count: number; totalPayout: number }>;
  totalsByStatusAndCurrency: Array<{ status: string; totalTHB: number }>;
};

/** The last top-level `$project` of the pipeline: the row projection. */
function lastProject(aggregate: jest.Mock): Row {
  const pipeline = aggregate.mock.calls[0][0] as Row[];
  const projects = pipeline.filter((stage) => '$project' in stage);
  return projects[projects.length - 1].$project as Row;
}

function statusesById(rows: unknown): Record<string, unknown> {
  return Object.fromEntries(
    (rows as Row[]).map((row) => [row._id, row.conversion_status]),
  );
}

describe('paid-only withdrawals (#3107 D3)', () => {
  let previous: string | undefined;

  beforeEach(() => {
    previous = process.env.PAID_ONLY_WITHDRAW_FROM;
    delete process.env.PAID_ONLY_WITHDRAW_FROM;
  });

  afterEach(() => {
    if (previous === undefined) {
      delete process.env.PAID_ONLY_WITHDRAW_FROM;
    } else {
      process.env.PAID_ONLY_WITHDRAW_FROM = previous;
    }
    jest.restoreAllMocks();
  });

  describe('the withdraw gate (checkWithdraw)', () => {
    it('given PAID_ONLY_WITHDRAW_FROM unset > checkWithdraw matches the approved filter, as today', async () => {
      const { service, aggregate } = buildService(GATE_ROWS);

      await service.checkWithdraw(USER_ID.toString());

      expect(aggregate.mock.calls[0][0][0].$match).toEqual(
        buildApprovedUserConversionsFilter(USER_ID),
      );
    });

    it('given PAID_ONLY_WITHDRAW_FROM set > checkWithdraw adds the Confirmed clauses to both branches', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service, aggregate } = buildService(GATE_ROWS);

      await service.checkWithdraw(USER_ID.toString());

      const match = aggregate.mock.calls[0][0][0].$match as {
        $or: Array<{ $or: unknown }>;
      };
      expect(match.$or[0].$or).toEqual(
        confirmedAfterCutoverMongoMatch(FROM).$or,
      );
      expect(match.$or[1].$or).toEqual(
        confirmedAfterCutoverMongoMatch(FROM).$or,
      );
    });

    it("given an invalid PAID_ONLY_WITHDRAW_FROM > the gate keeps today's filter", async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = 'the tenth, please';
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      const { service, aggregate } = buildService(GATE_ROWS);

      await service.checkWithdraw(USER_ID.toString());

      expect(aggregate.mock.calls[0][0][0].$match).toEqual(
        buildApprovedUserConversionsFilter(USER_ID),
      );
      expect(warn).toHaveBeenCalled();
    });
  });

  describe('the unused checkWithdraw2 switch', () => {
    it('given PAID_ONLY_WITHDRAW_FROM set > its approved find adds the Confirmed clauses to both branches', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service, find } = buildService(GATE_ROWS);
      // The rows give the net amount room above the withdrawal minimum.
      find.mockImplementation(() => chain(GATE_ROWS));
      jest
        .spyOn(service, 'getConversionIdsWithdrawedByUserId')
        .mockResolvedValue([]);

      await service.checkWithdraw2(USER_ID.toString());

      const filter = find.mock.calls[0][0] as {
        $or: Array<{ $or: unknown }>;
      };
      expect(filter.$or[0].$or).toEqual(
        confirmedAfterCutoverMongoMatch(FROM).$or,
      );
      expect(filter.$or[1].$or).toEqual(
        confirmedAfterCutoverMongoMatch(FROM).$or,
      );
    });
  });

  describe('the member wallet (listCheckWithdrawNew)', () => {
    it('given the cut-over set > the member wallet sends the waiting order as pending in rows, buckets and totals', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service } = buildService(ROWS);

      const result = (await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      )) as unknown as WalletList;

      expect(statusesById(result.allConversions)).toEqual({
        awaiting: 'pending',
        paid: 'approved',
        grandfathered: 'approved',
        accesstrade: 'approved',
        open: 'pending',
        declined: 'rejected',
      });
      expect(result.data.approved.count).toBe(3);
      expect(result.data.approved.totalPayout).toBe(112);
      expect(result.data.pending.count).toBe(2);
      expect(result.data.pending.totalPayout).toBe(49);
      expect(result.data.rejected.count).toBe(1);
      const approvedTotals = (
        result.totalsByStatusAndCurrency as Array<{
          status: string;
          totalTHB: number;
        }>
      ).find((entry) => entry.status === 'approved');
      expect(approvedTotals?.totalTHB).toBe(112);
      for (const row of result.allConversions as Row[]) {
        expect(row).not.toHaveProperty('member_paid_only');
      }
    });

    it('given the cut-over set > the member route projects the paid-only facts', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service, aggregate } = buildService(ROWS);

      await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      );

      expect(lastProject(aggregate).member_paid_only).toEqual(
        EXPECTED_PROJECTION,
      );
    });

    it('given the cut-over unset > the member wallet is unchanged and projects nothing new', async () => {
      const { service, aggregate } = buildService(ROWS);

      const result = (await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      )) as unknown as WalletList;

      expect(result.data.approved.count).toBe(4);
      expect(result.data.approved.totalPayout).toBe(152);
      expect(lastProject(aggregate)).not.toHaveProperty('member_paid_only');
    });

    it('given the cut-over set > the admin route keeps the stored status and projects nothing new', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service, aggregate } = buildService(ROWS);

      const result = (await service.listCheckWithdrawNew(
        USER_ID.toString(),
      )) as unknown as WalletList;

      expect(statusesById(result.allConversions).awaiting).toBe('approved');
      expect(result.data.approved.totalPayout).toBe(152);
      expect(lastProject(aggregate)).not.toHaveProperty('member_paid_only');
    });
  });

  describe('the admin member page (listCheckWithdrawNew, adminRewardRows)', () => {
    it('given the cut-over set > the admin route marks the waiting order and keeps every stored status, bucket and total', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service } = buildService(ADMIN_ROWS);

      const result = (await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { adminRewardRows: true },
      )) as unknown as WalletList;

      expect(markedIds(result.allConversions)).toEqual(['awaiting']);
      expect(statusesById(result.allConversions)).toEqual({
        awaiting: 'approved',
        paid: 'approved',
        grandfathered: 'approved',
        accesstrade: 'approved',
        open: 'pending',
        declined: 'rejected',
      });
      expect({
        approvedCount: result.data.approved.count,
        approvedPayout: result.data.approved.totalPayout,
        pendingCount: result.data.pending.count,
        approvedTHB: result.totalsByStatusAndCurrency.find(
          (entry) => entry.status === 'approved',
        )?.totalTHB,
      }).toEqual({
        approvedCount: 4,
        approvedPayout: 152,
        pendingCount: 1,
        approvedTHB: 152,
      });
      expect(
        (result.allConversions as Row[])
          .filter((row) => 'admin_paid_only' in row)
          .map((row) => row._id),
      ).toEqual([]);
    });

    it('given the cut-over set > the admin route projects the admin facts and no member facts', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service, aggregate } = buildService(ADMIN_ROWS);

      await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { adminRewardRows: true },
      );

      const project = lastProject(aggregate);
      expect({
        admin: project.admin_paid_only,
        member: 'member_paid_only' in project,
      }).toEqual({ admin: EXPECTED_PROJECTION, member: false });
    });

    it('given the cut-over unset > the admin route projects nothing new and marks nothing', async () => {
      const { service, aggregate } = buildService(ROWS);

      const result = (await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { adminRewardRows: true },
      )) as unknown as WalletList;

      expect({
        projected: 'admin_paid_only' in lastProject(aggregate),
        marked: markedIds(result.allConversions),
      }).toEqual({ projected: false, marked: [] });
    });

    it('given the cut-over set > the member route gets no admin facts and no mark', async () => {
      process.env.PAID_ONLY_WITHDRAW_FROM = '2026-11-10T00:00:00+07:00';
      const { service, aggregate } = buildService(ROWS);

      const result = (await service.listCheckWithdrawNew(
        USER_ID.toString(),
        undefined,
        {},
        { memberStatusWords: true },
      )) as unknown as WalletList;

      expect({
        projected: 'admin_paid_only' in lastProject(aggregate),
        marked: markedIds(result.allConversions),
        awaiting: statusesById(result.allConversions).awaiting,
      }).toEqual({ projected: false, marked: [], awaiting: 'pending' });
    });
  });
});
