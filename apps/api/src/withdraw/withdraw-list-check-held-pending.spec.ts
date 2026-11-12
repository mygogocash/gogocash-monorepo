import { Types } from 'mongoose';

import { mapListCheckToWalletTxRows } from '../../../app/src/api/walletTransactions';
import { toMemberListCheck } from './member-withdraw';
import { WithdrawService } from './withdraw.service';

/**
 * #3095: a held order the team can still release reads as Pending on the
 * member route only, and no hold fact leaves the service on any route.
 */
const USER_ID = '507f1f77bcf86cd799439011';

type Row = Record<string, unknown>;

function chain(value: unknown) {
  return {
    sort: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue(value),
    }),
  };
}

function makeService(conversions: Record<string, unknown>[]) {
  const aggregate = jest.fn().mockReturnValue({
    exec: jest.fn().mockResolvedValue(conversions),
  });
  const service = new WithdrawService(
    {
      findOne: jest.fn().mockResolvedValue({
        _id: new Types.ObjectId(USER_ID),
        email: 'member@example.com',
      }),
    } as never,
    { find: jest.fn().mockReturnValue(chain([])) } as never,
    {
      findOne: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue({ max_cap: 100, system: 10 }),
      }),
    } as never,
    {} as never,
    { aggregate } as never,
    {} as never,
    {} as never,
    { find: jest.fn().mockReturnValue(chain([])) } as never,
    { findById: jest.fn() } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    // walletAdjustmentModel: list-check reports the adjustment net.
    {
      find: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  // No live FX in a unit test. THB converts to itself, so the THB totals are
  // the payouts themselves.
  jest
    .spyOn(service, 'convertCurrencyUsd')
    .mockResolvedValue({ usdAmount: 0 } as never);
  jest
    .spyOn(service, 'convertCurrencyThb')
    .mockImplementation(async (_currency: string, amount: number) => ({
      amount,
      exchangeRate: 1,
    }));
  return { service, aggregate };
}

function held(
  id: string,
  payoutNew: number,
  original: string,
  facts?: Row,
): Row {
  return {
    _id: id,
    conversion_id: id,
    conversion_status: 'quarantined',
    original_conversion_status: original,
    offer_name: 'Lazada Talent (TH)',
    currency: 'THB',
    payout: payoutNew,
    payoutNew,
    ...(facts ? { member_hold: facts } : {}),
  };
}

function rows(): Row[] {
  return [
    held('h-approved', 40, 'approved', {
      flag_reason: 'unmatched_attribution',
    }),
    // Nulls where a projection of missing fields might read them: not a refusal and not a receipt.
    held('h-pending', 5, 'pending', {
      flag_reason: 'predates_mint',
      release_refused_reason: null,
      hold_release: null,
    }),
    held('h-rejected', 3, 'rejected', { flag_reason: 'unmatched_attribution' }),
    held('h-compensated', 7, 'approved', { flag_reason: 'order_compensated' }),
    held('h-refused', 11, 'approved', {
      flag_reason: 'unmatched_attribution',
      release_refused_reason: 'lifecycle_quarantined',
    }),
    held('h-released', 13, 'approved', {
      flag_reason: 'unmatched_attribution',
      hold_release: {
        at: '2026-10-20T03:00:00.000Z',
        by: 'ops-reviewer',
        reason: 'unmatched_attribution',
      },
    }),
    {
      _id: 'p-open',
      conversion_id: 'p-open',
      conversion_status: 'pending',
      offer_name: 'Shopee TH - CPS',
      currency: 'THB',
      payout: 9,
      payoutNew: 9,
    },
    {
      _id: 'a-paid',
      conversion_id: 'a-paid',
      conversion_status: 'approved',
      offer_name: 'Shopee TH - CPS',
      currency: 'THB',
      payout: 100,
      payoutNew: 100,
    },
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

function bucketIds(result: { data: unknown }, status: string): string[] {
  const data = result.data as Record<string, { items: Row[] }>;
  return data[status].items.map((row) => String(row._id)).sort();
}

function findRow(list: unknown, id: string): Row {
  const found = (list as Row[]).find((row) => row._id === id);
  if (!found) {
    throw new Error(`no row ${id}`);
  }
  return found;
}

/** No hold fact on any row, and none in the serialised response. */
function expectNoHoldFacts(result: { allConversions: unknown }): void {
  for (const row of result.allConversions as Row[]) {
    expect(Object.prototype.hasOwnProperty.call(row, 'member_hold')).toBe(
      false,
    );
  }
  const json = JSON.stringify(result);
  for (const word of [
    'member_hold',
    'flag_reason',
    'unmatched_attribution',
    'predates_mint',
    'order_compensated',
    'lifecycle_quarantined',
    'ops-reviewer',
  ]) {
    expect(json).not.toContain(word);
  }
}

describe('listCheckWithdrawNew held orders (#3095)', () => {
  it('listCheckWithdrawNew > given memberStatusWords > then the row projection reads the three hold facts and the two held-order facts (#3108 item 4)', async () => {
    const { service, aggregate } = makeService(rows());

    await service.listCheckWithdrawNew(
      USER_ID,
      undefined,
      {},
      {
        memberStatusWords: true,
      },
    );

    const project = lastProject(aggregate);
    expect(project.member_hold).toEqual({
      flag_reason: '$flag_reason',
      release_refused_reason: '$raw.release_refused_reason',
      hold_release: '$hold_release',
      flagged: '$flagged',
      partner_reversal_open_at: '$partner_reversal_open_at',
    });
    expect(Object.keys(project)).not.toContain('flag_reason');
  });

  it('listCheckWithdrawNew > given no option > then the row projection has no hold facts', async () => {
    const { service, aggregate } = makeService(rows());

    await service.listCheckWithdrawNew(USER_ID);

    const project = lastProject(aggregate);
    expect(Object.keys(project)).not.toContain('member_hold');
    expect(Object.keys(project)).not.toContain('flag_reason');
  });

  it('listCheckWithdrawNew > given memberStatusWords > then a hold the team can still release is pending in the rows, buckets and totals', async () => {
    const { service } = makeService(rows());

    const result = await service.listCheckWithdrawNew(
      USER_ID,
      undefined,
      {},
      {
        memberStatusWords: true,
      },
    );

    expect(statusesById(result.allConversions)).toEqual({
      'h-approved': 'pending',
      'h-pending': 'pending',
      // Owner rule D1 (12 Nov 2026): no On hold. Only the shop's own refusal
      // is Rejected; every other hold is still in process: Pending.
      'h-rejected': 'rejected',
      'h-compensated': 'pending',
      'h-refused': 'pending',
      'h-released': 'pending',
      'p-open': 'pending',
      'a-paid': 'approved',
    });
    expect(totalsByStatus(result)).toEqual({
      pending: { count: 6, totalTHB: 85 },
      rejected: { count: 1, totalTHB: 3 },
      approved: { count: 1, totalTHB: 100 },
    });
    expect(bucketIds(result, 'pending')).toEqual([
      'h-approved',
      'h-compensated',
      'h-pending',
      'h-refused',
      'h-released',
      'p-open',
    ]);
    expect(bucketIds(result, 'rejected')).toEqual(['h-rejected']);
    expect(
      (result.data as Record<string, unknown>).quarantined,
    ).toBeUndefined();
    expect(findRow(result.allConversions, 'h-approved')).toMatchObject({
      payout: 40,
      payoutNew: 40,
      original_conversion_status: 'approved',
      rejection_reason_type: null,
      rejection_brand: null,
    });
  });

  it('listCheckWithdrawNew > given no option > then every row keeps its stored status and the totals follow it', async () => {
    const { service } = makeService(rows());

    const result = await service.listCheckWithdrawNew(USER_ID);

    expect(statusesById(result.allConversions)).toEqual({
      'h-approved': 'quarantined',
      'h-pending': 'quarantined',
      'h-rejected': 'quarantined',
      'h-compensated': 'quarantined',
      'h-refused': 'quarantined',
      'h-released': 'quarantined',
      'p-open': 'pending',
      'a-paid': 'approved',
    });
    expect(totalsByStatus(result)).toEqual({
      pending: { count: 1, totalTHB: 9 },
      quarantined: { count: 6, totalTHB: 79 },
      approved: { count: 1, totalTHB: 100 },
    });
  });

  it('listCheckWithdrawNew > given memberStatusWords > then no hold fact leaves the service', async () => {
    const { service } = makeService(rows());

    const result = await service.listCheckWithdrawNew(
      USER_ID,
      undefined,
      {},
      {
        memberStatusWords: true,
      },
    );

    expectNoHoldFacts(result);
  });

  it('listCheckWithdrawNew > given no option > then no hold fact leaves the service', async () => {
    const { service } = makeService(rows());

    const result = await service.listCheckWithdrawNew(USER_ID);

    expectNoHoldFacts(result);
  });

  it('listCheckWithdrawNew > given a held row with no hold facts on the member route > then it reads pending, never On hold', async () => {
    const { service } = makeService([
      ...rows(),
      held('h-nofacts', 17, 'approved'),
    ]);

    const result = await service.listCheckWithdrawNew(
      USER_ID,
      undefined,
      {},
      {
        memberStatusWords: true,
      },
    );

    expect(statusesById(result.allConversions)['h-nofacts']).toBe('pending');
  });

  it('mapListCheckToWalletTxRows > given the member response > then a releasable hold reads as Pending in the wallet', async () => {
    const { service } = makeService(rows());

    const member = toMemberListCheck(
      await service.listCheckWithdrawNew(
        USER_ID,
        undefined,
        {},
        {
          memberStatusWords: true,
        },
      ),
    );
    const wallet = new Map(
      mapListCheckToWalletTxRows(member).map((row) => [row.id, row] as const),
    );

    expect(wallet.get('conv-h-approved')).toMatchObject({
      status: 'pending',
      statusLabel: 'Pending',
    });
    expect(wallet.get('conv-h-pending')).toMatchObject({
      status: 'pending',
      statusLabel: 'Pending',
    });
    expect(wallet.get('conv-h-rejected')).toMatchObject({
      status: 'failed',
      statusLabel: 'Failed',
    });
    expect(wallet.get('conv-h-compensated')).toMatchObject({
      status: 'pending',
      statusLabel: 'Pending',
    });
  });
});

/** #3107 follow-up 5: one row per stored word the member must not see. */
function plain(id: string, status: string, payoutNew: number): Row {
  return {
    _id: id,
    conversion_id: id,
    conversion_status: status,
    offer_name: 'Shopee TH - CPS',
    currency: 'THB',
    payout: payoutNew,
    payoutNew,
  };
}

function wordRows(): Row[] {
  return [
    plain('w-approved', 'approved', 100),
    plain('w-paid', 'paid', 20),
    plain('w-pending', 'pending', 9),
    plain('w-processing', 'processing', 4),
    plain('w-rejected', 'rejected', 3),
    plain('w-reversed', 'reversed', 6),
    plain('w-declined', 'declined', 8),
    plain('w-cancelled', 'cancelled', 1),
    plain('w-failed', 'failed', 50),
    held('h-compensated', 7, 'approved', { flag_reason: 'order_compensated' }),
  ];
}

function statusById(rows: unknown): Record<string, unknown> {
  return Object.fromEntries(
    (rows as Row[]).map((row) => [row.conversion_id, row.conversion_status]),
  );
}

describe('listCheckWithdrawNew member status words (#3107)', () => {
  it('listCheckWithdrawNew > given memberStatusWords > then every row reads pending, approved or rejected and the buckets and totals follow', async () => {
    const { service } = makeService(wordRows());

    const result = await service.listCheckWithdrawNew(
      USER_ID,
      undefined,
      {},
      { memberStatusWords: true },
    );

    expect(statusById(result.allConversions)).toEqual({
      'w-approved': 'approved',
      'w-paid': 'approved',
      'w-pending': 'pending',
      'w-processing': 'pending',
      'w-rejected': 'rejected',
      'w-reversed': 'rejected',
      'w-declined': 'rejected',
      'w-cancelled': 'rejected',
      'w-failed': 'rejected',
      'h-compensated': 'pending',
    });
    expect(Object.keys(result.data).sort()).toEqual([
      'approved',
      'pending',
      'rejected',
    ]);
    const buckets = result.data as Record<
      string,
      { count: number; totalPayout: number }
    >;
    expect(buckets.approved).toMatchObject({ count: 2, totalPayout: 120 });
    // Owner rule D1 (12 Nov 2026): the held order reads Pending, no On hold.
    expect(buckets.pending).toMatchObject({ count: 3, totalPayout: 20 });
    expect(buckets.rejected).toMatchObject({ count: 5, totalPayout: 68 });
    expect(
      (
        result.totalsByStatusAndCurrency as Array<{
          status: string;
          totalTHB: number;
        }>
      )
        .map((t) => [t.status, t.totalTHB])
        .sort(),
    ).toEqual([
      ['approved', 120],
      ['pending', 20],
      ['rejected', 68],
    ]);
  });

  it('listCheckWithdrawNew > given no option > then every row keeps its stored status', async () => {
    const { service } = makeService(wordRows());

    const result = await service.listCheckWithdrawNew(USER_ID);

    expect(statusById(result.allConversions)).toEqual({
      'w-approved': 'approved',
      'w-paid': 'paid',
      'w-pending': 'pending',
      'w-processing': 'processing',
      'w-rejected': 'rejected',
      'w-reversed': 'reversed',
      'w-declined': 'declined',
      'w-cancelled': 'cancelled',
      'w-failed': 'failed',
      'h-compensated': 'quarantined',
    });
    expect(Object.keys(result.data).sort()).toEqual([
      'approved',
      'cancelled',
      'declined',
      'failed',
      'pending',
      'processing',
      'quarantined',
      'rejected',
      'reversed',
    ]);
  });

  it('listCheckWithdrawNew > given memberStatusWords > then a cancelled, reversed or failed order keeps the reason its own word gives', async () => {
    const member = await makeService(wordRows()).service.listCheckWithdrawNew(
      USER_ID,
      undefined,
      {},
      { memberStatusWords: true },
    );
    const admin =
      await makeService(wordRows()).service.listCheckWithdrawNew(USER_ID);

    for (const id of [
      'w-reversed',
      'w-cancelled',
      'w-declined',
      'w-rejected',
    ]) {
      expect(findRow(member.allConversions, id).rejection_reason_type).toBe(
        findRow(admin.allConversions, id).rejection_reason_type,
      );
    }
    expect(findRow(member.allConversions, 'w-reversed')).toMatchObject({
      conversion_status: 'rejected',
      rejection_reason_type: 'cancelled_or_returned',
    });
    expect(findRow(member.allConversions, 'w-cancelled')).toMatchObject({
      conversion_status: 'rejected',
      rejection_reason_type: 'cancelled_or_returned',
    });
    expect(findRow(member.allConversions, 'w-failed')).toMatchObject({
      conversion_status: 'rejected',
      rejection_reason_type: 'other',
    });
  });

  it('mapListCheckToWalletTxRows > given the member response > then a declined order reads Failed and a processing order reads Pending in every app build', async () => {
    const { service } = makeService(wordRows());

    const member = toMemberListCheck(
      await service.listCheckWithdrawNew(
        USER_ID,
        undefined,
        {},
        { memberStatusWords: true },
      ),
    );
    const wallet = new Map(
      mapListCheckToWalletTxRows(member).map((row) => [row.id, row] as const),
    );

    expect(wallet.get('conv-w-declined')).toMatchObject({
      status: 'failed',
      statusLabel: 'Failed',
    });
    expect(wallet.get('conv-w-reversed')).toMatchObject({
      status: 'failed',
      statusLabel: 'Failed',
    });
    expect(wallet.get('conv-w-failed')).toMatchObject({
      status: 'failed',
      statusLabel: 'Failed',
    });
    expect(wallet.get('conv-w-processing')).toMatchObject({
      status: 'pending',
      statusLabel: 'Pending',
    });
    expect(wallet.get('conv-w-paid')).toMatchObject({
      status: 'success',
      statusLabel: 'Success',
    });
    expect(wallet.get('conv-h-compensated')).toMatchObject({
      status: 'pending',
      statusLabel: 'Pending',
    });
  });
});
