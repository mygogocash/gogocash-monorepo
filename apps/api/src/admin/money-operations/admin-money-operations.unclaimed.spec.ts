import { ForbiddenException } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';
import { AdminMoneyOperationsService } from './admin-money-operations.service';

/**
 * #3108 slice 3: the read-only Unclaimed list. HQ only, one bounded page of
 * held untagged Involve orders, each with the missing-order claims that name
 * one of its order numbers. Nothing here writes.
 */

const COUNTRY_ACCESS = {
  ...HQ_ACCESS,
  countrySet: ['TH'],
} as unknown as AdminGeoAccess;
const USER = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const LAZADA_ORDER = '9000000000003516';
const SHOPEE_ORDER = '2208017777777';
const FILTER = {
  conversion_status: 'quarantined',
  flag_reason: 'unattributed_manual_link',
};

const LAZADA_ROW = {
  conversion_id: 900003516,
  source: 'involve',
  offer_id: 4648,
  offer_name: 'Lazada Talent TH',
  market: 'TH',
  merchant_id: 1,
  adv_sub2: LAZADA_ORDER,
  payout: 30.5,
  sale_amount: 500,
  currency: 'THB',
  datetime_conversion: '2026-07-31T20:30:00.000Z',
  ingest_fx_pending: false,
  createdAt: new Date('2026-08-01T00:00:00.000Z'),
  raw: { original_conversion_status: 'approved' },
};

const SHOPEE_ROW = {
  conversion_id: 900004000,
  source: 'involve',
  offer_id: 5031,
  offer_name: 'Shopee TH - CPS',
  market: 'TH',
  adv_sub1: `220801ABCDEFGH|${SHOPEE_ORDER}`,
  payout: 12,
  currency: 'THB',
  createdAt: new Date('2026-08-02T00:00:00.000Z'),
  raw: { original_conversion_status: 'approved' },
};

/** A `missionorders` claim as the claim read returns it. */
function claimDoc(
  id: string,
  userId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    user_id: userId,
    order_id: LAZADA_ORDER,
    status: 'pending',
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 4648,
      name: 'Lazada Talent',
    },
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    ...overrides,
  };
}

type Chain = {
  select: jest.Mock;
  sort: jest.Mock;
  skip: jest.Mock;
  limit: jest.Mock;
  maxTimeMS: jest.Mock;
  lean: jest.Mock;
  exec: jest.Mock;
};

/** A read that resolves to `resolve()`, recording the query methods chained on it. */
function chain(resolve: () => unknown): Chain {
  const q = {} as Chain;
  for (const name of [
    'select',
    'sort',
    'skip',
    'limit',
    'maxTimeMS',
    'lean',
  ] as const) {
    q[name] = jest.fn(() => q);
  }
  q.exec = jest.fn(async () => resolve());
  return q;
}

function build(
  options: {
    rows?: Record<string, unknown>[];
    total?: number;
    claims?: Record<string, unknown>[];
    claimsError?: Error;
  } = {},
) {
  const conversionRows = chain(() => options.rows ?? []);
  const conversionModel = {
    find: jest.fn((_filter: Record<string, unknown>) => conversionRows),
    countDocuments: jest.fn((_filter: Record<string, unknown>) => ({
      exec: jest.fn(async () => options.total ?? (options.rows ?? []).length),
    })),
  };
  const claimRows = chain(() => {
    if (options.claimsError) throw options.claimsError;
    return options.claims ?? [];
  });
  const claimModel = {
    find: jest.fn((_filter: Record<string, unknown>) => claimRows),
  };
  const unused = {} as never;
  const service = new AdminMoneyOperationsService(
    new MongoAdminMoneyOperationsAdapter(
      unused,
      unused,
      conversionModel as never,
      claimModel as never,
    ),
    conversionModel as never,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
  );
  return { service, conversionModel, conversionRows, claimModel, claimRows };
}

type ListedRow = Record<string, unknown>;

describe('the Unclaimed list (#3108 slice 3)', () => {
  it('is HQ-only, and reads nothing for a country admin', async () => {
    const ctx = build({ rows: [LAZADA_ROW] });

    await expect(
      ctx.service.listUnclaimedConversions({}, COUNTRY_ACCESS),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(ctx.conversionModel.find).not.toHaveBeenCalled();
    expect(ctx.conversionModel.countDocuments).not.toHaveBeenCalled();
    expect(ctx.claimModel.find).not.toHaveBeenCalled();
  });

  it('filters to held untagged Involve orders, oldest first, and counts the same filter', async () => {
    const ctx = build({ rows: [LAZADA_ROW] });

    await ctx.service.listUnclaimedConversions({}, HQ_ACCESS);

    expect(ctx.conversionModel.find).toHaveBeenCalledWith(FILTER);
    expect(ctx.conversionModel.countDocuments).toHaveBeenCalledWith(FILTER);
    expect(ctx.conversionRows.sort).toHaveBeenCalledWith({
      createdAt: 1,
      _id: 1,
    });
    expect(ctx.conversionRows.select).toHaveBeenCalledWith(
      expect.stringContaining('raw.original_conversion_status'),
    );
  });

  it('pages with skip and limit, and defaults to page 1 of 50', async () => {
    const second = build({ rows: [LAZADA_ROW] });
    const page = await second.service.listUnclaimedConversions(
      { page: 2, limit: 25 },
      HQ_ACCESS,
    );
    expect(second.conversionRows.skip).toHaveBeenCalledWith(25);
    expect(second.conversionRows.limit).toHaveBeenCalledWith(25);
    expect(page).toMatchObject({ page: 2, limit: 25 });

    const first = build({ rows: [LAZADA_ROW] });
    const defaults = await first.service.listUnclaimedConversions(
      {},
      HQ_ACCESS,
    );
    expect(first.conversionRows.skip).toHaveBeenCalledWith(0);
    expect(first.conversionRows.limit).toHaveBeenCalledWith(50);
    expect(defaults).toMatchObject({ page: 1, limit: 50 });
  });

  it('takes the total from the count, not from the page', async () => {
    const ctx = build({ rows: [LAZADA_ROW], total: 62 });

    await expect(
      ctx.service.listUnclaimedConversions({}, HQ_ACCESS),
    ).resolves.toMatchObject({ total: 62, rows: [expect.any(Object)] });
  });

  it('matches a Lazada order by adv_sub2 and a Shopee order by its adv_sub1 second part', async () => {
    const ctx = build({
      rows: [LAZADA_ROW, SHOPEE_ROW],
      claims: [
        claimDoc('c1', USER, { order_id: LAZADA_ORDER }),
        claimDoc('c2', USER, {
          order_id: SHOPEE_ORDER,
          offer_snapshot: {
            source: 'involve',
            provider_offer_id: 5031,
            name: 'Shopee TH - CPS',
          },
        }),
      ],
    });

    const page = (await ctx.service.listUnclaimedConversions(
      {},
      HQ_ACCESS,
    )) as { rows: ListedRow[] };

    expect(page.rows[0]).toMatchObject({
      conversion_id: '900003516',
      order_numbers: [LAZADA_ORDER],
      claimant_ids: [USER],
      claims: [expect.objectContaining({ claim_id: 'c1' })],
      attach_block: null,
    });
    expect(page.rows[1]).toMatchObject({
      order_numbers: expect.arrayContaining([SHOPEE_ORDER]),
      claimant_ids: [USER],
      claims: [expect.objectContaining({ claim_id: 'c2' })],
      attach_block: null,
    });
    expect(ctx.claimModel.find).toHaveBeenCalledWith({
      status: { $ne: 'rejected' },
    });
    expect(ctx.claimRows.limit).toHaveBeenCalledWith(5001);
    expect(ctx.claimRows.maxTimeMS).toHaveBeenCalledWith(5000);
  });

  it('lists one member with two claims as one claimant, attachable', async () => {
    const ctx = build({
      rows: [LAZADA_ROW],
      claims: [claimDoc('c1', USER), claimDoc('c2', USER)],
    });

    const page = (await ctx.service.listUnclaimedConversions(
      {},
      HQ_ACCESS,
    )) as { rows: ListedRow[] };

    expect(page.rows[0]).toMatchObject({
      claimant_ids: [USER],
      attach_block: null,
    });
    expect(page.rows[0].claims).toHaveLength(2);
  });

  it('reads no claims when no row names an order number', async () => {
    const ctx = build({
      rows: [
        {
          conversion_id: 9,
          source: 'involve',
          raw: { original_conversion_status: 'approved' },
        },
      ],
    });

    const page = (await ctx.service.listUnclaimedConversions(
      {},
      HQ_ACCESS,
    )) as { claims_complete: boolean; rows: ListedRow[] };

    expect(ctx.claimModel.find).not.toHaveBeenCalled();
    expect(page.claims_complete).toBe(true);
    expect(page.rows[0]).toMatchObject({
      order_numbers: [],
      attach_block: 'no_order_number',
    });
  });

  it('gives the reason an order cannot be attached: partner rejection, not Involve, two claimants', async () => {
    const ctx = build({
      rows: [
        {
          ...LAZADA_ROW,
          conversion_id: 1,
          raw: { original_conversion_status: 'rejected' },
        },
        { ...LAZADA_ROW, conversion_id: 2, source: 'optimise' },
        { ...LAZADA_ROW, conversion_id: 3 },
      ],
      claims: [
        claimDoc('c1', USER, { order_id: LAZADA_ORDER }),
        claimDoc('c2', OTHER, { order_id: LAZADA_ORDER }),
      ],
    });

    const page = (await ctx.service.listUnclaimedConversions(
      {},
      HQ_ACCESS,
    )) as { rows: ListedRow[] };

    expect(page.rows.map((row) => row.attach_block)).toEqual([
      'partner_rejected',
      'not_involve',
      'claims_conflict',
    ]);
    expect(page.rows[2]).toMatchObject({ claimant_ids: [USER, OTHER] });
  });

  it('marks the claims unreadable and the list incomplete, and blocks attach', async () => {
    const ctx = build({
      rows: [LAZADA_ROW],
      claimsError: new Error('read timeout'),
    });

    await expect(
      ctx.service.listUnclaimedConversions({}, HQ_ACCESS),
    ).resolves.toMatchObject({
      claims_complete: false,
      rows: [
        expect.objectContaining({
          claims: [],
          attach_block: 'claims_unreadable',
        }),
      ],
    });
  });

  it('shows each payout exactly, and keeps answering when one payout is not a decimal', async () => {
    const ctx = build({
      rows: [
        { ...LAZADA_ROW, payout: 30.5 },
        { ...LAZADA_ROW, conversion_id: 2, payout: 1e-7 },
      ],
    });

    await expect(
      ctx.service.listUnclaimedConversions({}, HQ_ACCESS),
    ).resolves.toMatchObject({
      rows: [
        expect.objectContaining({ payout: '30.5' }),
        expect.objectContaining({ payout: null }),
      ],
      payout_by_currency: { THB: '30.5' },
    });
  });
});
