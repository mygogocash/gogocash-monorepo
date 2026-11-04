import { Types } from 'mongoose';

import { WithdrawService } from './withdraw.service';

/*
 * #3107 D3-B follow-up 2 and review r2 LOW 5: the admin member page marks an
 * order whose take-back line is open, and lists each take-back and restore
 * line as its own row, never as a reward. Display only: no status, bucket or
 * total changes, and the member route is untouched.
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

type Row = Record<string, unknown>;

const ORDER: Row = {
  _id: 'order',
  conversion_id: 900001,
  offer_name: 'Lazada TH - CPS',
  conversion_status: 'approved',
  currency: 'THB',
  payout: 170,
  payoutNew: 50,
  sale_amount: 1000,
  datetime_conversion: new Date('2026-10-20T00:00:00.000Z'),
};

/** The same order, with the take-back marker as the admin projection reads it. */
const TAKEN: Row = {
  ...ORDER,
  _id: 'taken',
  admin_partner_reversal_open_at: new Date('2026-10-29T03:00:00.000Z'),
};

const TAKE_BACK_LINE: Row = {
  _id: new Types.ObjectId(),
  user_id: USER_ID,
  type: 'debit',
  amount: 50,
  currency: 'THB',
  reason: 'Lazada notice: Order was cancelled or returned',
  admin_id: 'system:partner-reversal',
  admin_name: 'Partner notice (automatic)',
  createdAt: new Date('2026-10-29T03:00:00.000Z'),
  partner_reversal: {
    kind: 'take_back',
    conversion_id: '900001',
    source: 'involve',
    episode: 1,
    partner_status: 'rejected',
    brand: 'Lazada',
  },
};

const RESTORE_LINE: Row = {
  ...TAKE_BACK_LINE,
  _id: new Types.ObjectId(),
  type: 'credit',
  reason: 'Lazada notice: confirmed again',
  createdAt: new Date('2026-11-05T03:00:00.000Z'),
  partner_reversal: {
    ...(TAKE_BACK_LINE.partner_reversal as Row),
    kind: 'restore',
    partner_status: 'approved',
  },
};

const GIVEAWAY: Row = {
  _id: new Types.ObjectId(),
  user_id: USER_ID,
  type: 'credit',
  amount: 20,
  currency: 'THB',
  reason: 'Launch giveaway',
  reward_kind: 'giveaway',
  admin_id: 'a1',
  admin_name: 'Ops Admin',
  createdAt: new Date('2026-10-25T03:00:00.000Z'),
};

/** The part of the member wallet these tests assert on. */
type WalletList = {
  allConversions: Row[];
  data: Record<string, { count: number; totalPayout: number }>;
  totalsByStatusAndCurrency: Array<{ status: string; totalTHB: number }>;
};

function chain(value: unknown) {
  const lean = jest.fn().mockResolvedValue(value);
  return { lean, sort: jest.fn(() => ({ lean })) };
}

function buildService(rows: Row[], adjustments: Row[] = []) {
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
  const service = new WithdrawService(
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
    { find: jest.fn(() => chain(adjustments)) } as never, // walletAdjustmentModel
    unused as never, // involveService
    unused as never, // pointService
    unused as never, // connection
    unused as never, // adminActivity
    unused as never, // notifications
    unused as never, // opsAlerts
    unused as never, // revenueCatOptions
    unused as never, // gogopassIndexReadiness
    unused as never, // marketAvailability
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

function byDatetime(a: Row, b: Row): number {
  return (
    (a.datetime_conversion as Date).getTime() -
    (b.datetime_conversion as Date).getTime()
  );
}

describe('partner take-back on the admin member page (#3107 D3-B)', () => {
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

  it('admin route > an order with an open take-back is marked Taken back and keeps its stored status, bucket and total, with the cut-over unset', async () => {
    const { service } = buildService([TAKEN, ORDER]);

    const result = (await service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as unknown as WalletList;

    const rows = result.allConversions as Row[];
    expect({
      marked: rows
        .filter((row) => row.partner_reversal_open === true)
        .map((row) => row._id),
      statuses: statusesById(rows),
      approvedCount: result.data.approved.count,
      keys: rows
        .filter((row) => 'admin_partner_reversal_open_at' in row)
        .map((row) => row._id),
    }).toEqual({
      marked: ['taken'],
      statuses: { taken: 'approved', order: 'approved' },
      approvedCount: 2,
      keys: [],
    });
  });

  it('admin route > the projection carries the take-back marker; the member route projects none and marks nothing', async () => {
    const admin = buildService([TAKEN]);
    await admin.service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    );
    const member = buildService([TAKEN]);
    const memberResult = (await member.service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { memberStatusWords: true },
    )) as unknown as WalletList;

    expect({
      admin: lastProject(admin.aggregate).admin_partner_reversal_open_at,
      memberProjected:
        'admin_partner_reversal_open_at' in lastProject(member.aggregate),
      memberMarked: (memberResult.allConversions as Row[])
        .filter((row) => 'partner_reversal_open' in row)
        .map((row) => row._id),
    }).toEqual({
      admin: '$partner_reversal_open_at',
      memberProjected: false,
      memberMarked: [],
    });
  });

  it('admin route > the take-back debit and the restore credit each get their own row, signed, and neither is a reward', async () => {
    const { service } = buildService(
      [ORDER],
      [TAKE_BACK_LINE, RESTORE_LINE, GIVEAWAY],
    );

    const result = (await service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as unknown as WalletList;

    const rows = result.allConversions as Row[];
    expect(
      rows
        .filter((row) => row.row_kind === 'partner_reversal')
        .sort(byDatetime),
    ).toEqual([
      {
        _id: String(TAKE_BACK_LINE._id),
        row_kind: 'partner_reversal',
        partner_reversal_kind: 'take_back',
        conversion_id: '900001',
        offer_name: 'Lazada',
        reason: 'Lazada notice: Order was cancelled or returned',
        source: 'wallet_adjustment',
        conversion_status: 'approved',
        currency: 'THB',
        payout: -50,
        payoutNew: -50,
        sale_amount: 0,
        datetime_conversion: TAKE_BACK_LINE.createdAt,
        given_at: TAKE_BACK_LINE.createdAt,
      },
      {
        _id: String(RESTORE_LINE._id),
        row_kind: 'partner_reversal',
        partner_reversal_kind: 'restore',
        conversion_id: '900001',
        offer_name: 'Lazada',
        reason: 'Lazada notice: confirmed again',
        source: 'wallet_adjustment',
        conversion_status: 'approved',
        currency: 'THB',
        payout: 50,
        payoutNew: 50,
        sale_amount: 0,
        datetime_conversion: RESTORE_LINE.createdAt,
        given_at: RESTORE_LINE.createdAt,
      },
    ]);
    expect(
      rows.filter((row) => row.row_kind === 'reward').map((row) => row._id),
    ).toEqual([String(GIVEAWAY._id)]);
  });

  it('admin route > every other reward row is exactly as today', async () => {
    const { service } = buildService([ORDER], [GIVEAWAY]);

    const result = (await service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as unknown as WalletList;

    expect(
      (result.allConversions as Row[]).filter(
        (row) => row.row_kind === 'reward',
      ),
    ).toEqual([
      {
        _id: String(GIVEAWAY._id),
        row_kind: 'reward',
        reward_kind: 'giveaway',
        reason: 'Launch giveaway',
        reference: null,
        given_by: 'Ops Admin',
        given_at: GIVEAWAY.createdAt,
        source: 'wallet_adjustment',
        offer_name: 'Wallet credit',
        conversion_status: 'approved',
        currency: 'THB',
        payout: 20,
        payoutNew: 20,
        sale_amount: 0,
        datetime_conversion: GIVEAWAY.createdAt,
      },
    ]);
  });

  it('admin route > the line rows change no bucket or total', async () => {
    const withLines = buildService([ORDER], [TAKE_BACK_LINE, RESTORE_LINE]);
    const withoutLines = buildService([ORDER], []);

    const first = (await withLines.service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as unknown as WalletList;
    const second = (await withoutLines.service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { adminRewardRows: true },
    )) as unknown as WalletList;

    expect({
      data: first.data,
      totals: first.totalsByStatusAndCurrency,
    }).toEqual({
      data: second.data,
      totals: second.totalsByStatusAndCurrency,
    });
  });

  it('member route > no line rows and no mark', async () => {
    const { service } = buildService([TAKEN], [TAKE_BACK_LINE]);

    const result = (await service.listCheckWithdrawNew(
      USER_ID.toString(),
      undefined,
      {},
      { memberStatusWords: true },
    )) as unknown as WalletList;

    const rows = result.allConversions as Row[];
    expect({
      lineRows: rows.filter((row) => 'row_kind' in row).map((row) => row._id),
      marked: rows
        .filter((row) => 'partner_reversal_open' in row)
        .map((row) => row._id),
    }).toEqual({ lineRows: [], marked: [] });
  });
});
