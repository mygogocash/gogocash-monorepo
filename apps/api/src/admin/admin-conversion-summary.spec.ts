import { BadRequestException } from '@nestjs/common';

import { AdminService } from './admin.service';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from './summary/admin-v2-summary';

/*
 * #4361 (BE-02, page 20): the Pending, Approved and Rejected counts above
 * the conversion list. The fake collection evaluates the very `$match` the
 * service sends (and throws on an operator it does not model), so each test
 * runs the list's real filter over stored conversions. The parity tests run
 * the real list (`getConversionAll`) over the same rows for each status and
 * compare its total and its `$count` pipeline with that frame's count.
 */

type Row = Record<string, unknown>;
type Pipeline = Row[];
type Frame = 'pending' | 'approved' | 'rejected';
type Query = { search?: string; key?: string; market?: string };
type Counts = Record<Frame, number>;
type Call = { pipeline: Pipeline; options: unknown; exec: jest.Mock };

const FRAMES: Frame[] = ['pending', 'approved', 'rejected'];
const NOW = new Date('2026-10-30T05:00:00.000Z');
const FEE = { system: 20, max_cap: 300 };
const TIMED_OUT = Object.assign(new Error('operation exceeded time limit'), {
  code: 50,
  codeName: 'MaxTimeMSExpired',
});

const counts = (
  pending: number,
  approved: number,
  rejected: number,
): Counts => ({ pending, approved, rejected });
const ZERO = counts(0, 0, 0);
// Head office, no filter.
const ALL = counts(3, 5, 2);

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_AND_PH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN', 'PH'] },
  countrySet: ['VN', 'PH'],
};
// A region resolves to the union of its countries, never 'all'.
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'MY', 'ID', 'PH', 'SG'],
};
const INDOCHINA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['indochina'] },
  countrySet: ['VN', 'LA', 'KH'],
};
const NO_COUNTRIES: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};
// A region whose record is gone resolves to no country.
const REGION_GONE: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['retired'] },
  countrySet: [],
};

const USER_A = '665f0c0ffee0000000000001';
const USER_B = '665f0c0ffee0000000000002';
const A = `user_id:${USER_A}`;
const B = `user_id:${USER_B}`;

const stored = (fields: Row): Row => ({
  datetime_conversion: new Date('2026-10-27T08:15:00.000Z'),
  offer_name: 'Shopee',
  ...fields,
});

const ROWS: Row[] = [
  stored({
    conversion_id: 600101,
    conversion_status: 'pending',
    market: 'TH',
    aff_sub1: A,
    adv_sub1: 'ORD-A1',
  }),
  // No market: a row from before #1890, which the list reads as Thailand.
  stored({
    conversion_id: 600102,
    conversion_status: '  Pending ',
    aff_sub1: A,
    adv_sub1: 'ORD-A2',
  }),
  // A Conversion ID stored as text.
  stored({
    conversion_id: '600103',
    conversion_status: 'pending',
    market: 'VN',
    aff_sub1: B,
    adv_sub1: 'ORD-B1',
  }),
  stored({
    conversion_id: 600104,
    conversion_status: 'approved',
    market: 'TH',
    aff_sub1: A,
    adv_sub1: 'ORD-A3',
  }),
  // Legacy `paid`, which the list's Approved view lists.
  stored({
    conversion_id: 600105,
    conversion_status: 'paid',
    market: null,
    aff_sub1: B,
    adv_sub1: 'ORD-B2',
  }),
  stored({
    conversion_id: 600106,
    conversion_status: ' PAID ',
    market: 'VN',
    aff_sub1: A,
    adv_sub1: 'ORD-A4',
  }),
  stored({
    conversion_id: 600107,
    conversion_status: 'Approved',
    market: 'PH',
    aff_sub1: B,
    adv_sub1: 'ORD-B3',
  }),
  // Taken back (#3107): an open take-back line keeps the stored status.
  stored({
    conversion_id: 600108,
    conversion_status: 'approved',
    market: 'TH',
    aff_sub1: B,
    adv_sub1: 'X.*Y',
    partner_reversal_open_at: new Date('2026-10-28T02:00:00.000Z'),
  }),
  stored({
    conversion_id: 600109,
    conversion_status: 'rejected',
    market: 'TH',
    aff_sub1: A,
    adv_sub1: 'ORD-A5',
  }),
  stored({
    conversion_id: 600110,
    conversion_status: 'REJECTED',
    market: 'LA',
    aff_sub1: B,
    adv_sub1: 'ORD-B4',
  }),
  // Statuses no frame names, as no frame's list view lists them.
  ...[
    'reversed',
    'cancelled',
    'declined',
    'quarantined',
    'yet to consume',
    'invalid',
    'processing',
    '',
    'unapproved',
    'prepaid',
    'pending review',
  ].map((conversion_status, index) =>
    stored({
      conversion_id: 600120 + index,
      conversion_status,
      market: 'TH',
      aff_sub1: A,
      adv_sub1: `ORD-N${index}`,
    }),
  ),
  // No status at all.
  stored({
    conversion_id: 600140,
    market: 'TH',
    aff_sub1: A,
    adv_sub1: 'ORD-N-NONE',
  }),
];

// As MongoDB, for the operators the conversion list's filter sends: a
// missing field equals null, and a RegExp in `$in` tests strings only. Any
// other operator throws, so a changed filter fails loudly instead of
// matching by chance.
function matchesValue(value: unknown, condition: unknown): boolean {
  if (condition instanceof RegExp) {
    return typeof value === 'string' && condition.test(value);
  }
  if (condition === null) return value === null || value === undefined;
  if (typeof condition !== 'object') return value === condition;
  const operators = condition as Row;
  return Object.entries(operators).every(([operator, argument]) => {
    switch (operator) {
      case '$in':
        return (argument as unknown[]).some((item) =>
          matchesValue(value, item),
        );
      case '$regex':
        return (
          typeof value === 'string' &&
          new RegExp(argument as string, String(operators.$options ?? '')).test(
            value,
          )
        );
      case '$options':
        return true;
      default:
        throw new Error(`unsupported operator ${operator}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(row, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(row, branch));
    }
    if (key.startsWith('$')) throw new Error(`unsupported operator ${key}`);
    return matchesValue(row[key], condition);
  });
}

// The frame a count reads, from the first pattern of its status match.
function frameOf(match: Row): Frame | undefined {
  const status = match.conversion_status as { $in?: RegExp[] } | undefined;
  const first = status?.$in?.[0];
  return FRAMES.find((frame) => first?.source.includes(frame));
}

/**
 * The real AdminService over a fake `conversions` collection. `aggregate`
 * records each pipeline with its options, evaluates the first stage's
 * `$match` over ROWS, and answers a `$count` pipeline as MongoDB does (no
 * document when nothing matched); any other pipeline (the list's page) gets
 * the matched rows. With `timeOut`, that frame's count fails as a read past
 * `maxTimeMS` does. The model has no other method, so a `countDocuments` or
 * a `find` would throw.
 */
function setup(options: { fee?: typeof FEE | null; timeOut?: Frame } = {}) {
  const calls: Call[] = [];
  const conversionModel = {
    aggregate: jest.fn((pipeline: Pipeline, aggregateOptions?: unknown) => {
      const match = pipeline[0].$match as Row;
      const matched = ROWS.filter((row) => matches(row, match));
      const counting = pipeline.some((stage) => '$count' in stage);
      const exec = jest.fn(async () => {
        if (counting && options.timeOut && frameOf(match) === options.timeOut) {
          throw TIMED_OUT;
        }
        if (!counting) return matched.map((row) => ({ ...row }));
        return matched.length > 0 ? [{ total: matched.length }] : [];
      });
      calls.push({ pipeline, options: aggregateOptions, exec });
      return { exec };
    }),
  };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      exec: async () => (options.fee === undefined ? FEE : options.fee),
    })),
  };
  const service = Object.create(AdminService.prototype) as AdminService;
  Object.assign(service as unknown as Row, { conversionModel, feeRateModel });
  return { service, calls, conversionModel, feeRateModel };
}

/** The list's total for one status, and the `$count` pipeline it ran. */
async function listRun(query: Query, access: AdminGeoAccess, status: Frame) {
  const { service, calls } = setup();
  const page = await service.getConversionAll(
    1,
    10,
    query.search,
    query.key,
    status,
    query.market,
    access,
  );
  const count = calls.find(({ pipeline }) =>
    pipeline.some((stage) => '$count' in stage),
  );
  return { total: page.pagination.total, countPipeline: count?.pipeline };
}

const ZEROS: Array<[string, AdminGeoAccess, Query]> = [
  ['an admin with no country', NO_COUNTRIES, {}],
  ['a region whose record is gone', REGION_GONE, {}],
  [
    'an admin with no country who picks a market',
    NO_COUNTRIES,
    { market: 'TH' },
  ],
  ["a market outside the admin's countries", VN_AND_PH, { market: 'TH' }],
  ['a market a country admin cannot read', VN_AND_PH, { market: 'THA' }],
  [
    "a search the list would refuse, outside the admin's countries",
    VN_AND_PH,
    { market: 'TH', search: 'ann@example.com', key: 'email' },
  ],
];

const SCOPES: Array<[string, AdminGeoAccess, Counts]> = [
  ['head office, every conversion', HQ_ACCESS, ALL],
  ['Thailand, with the rows that have no market', TH_ONLY, counts(2, 3, 1)],
  ['Vietnam and the Philippines, without them', VN_AND_PH, counts(1, 2, 0)],
  ['a region with Thailand, with them', SEA_REGION, counts(3, 5, 1)],
  [
    'a region without Thailand, without them',
    INDOCHINA_REGION,
    counts(1, 1, 1),
  ],
];

const REFUSED: Array<[string, Query, string]> = [
  [
    'a search field the list does not have',
    { search: 'ann@example.com', key: 'email' },
    'The search key you provided is not valid.',
  ],
  [
    'a Conversion ID over 200 characters',
    { search: '9'.repeat(201), key: 'conversion_id' },
    'The conversion id you provided is not valid.',
  ],
  [
    'a blank Conversion ID',
    { search: '   ', key: 'conversion_id' },
    'The conversion id you provided is not valid.',
  ],
];

const SEARCHES: Array<[string, Query, Counts]> = [
  ['a member User ID', { search: USER_A, key: 'aff_sub1' }, counts(2, 2, 1)],
  [
    'a member User ID in capitals',
    { search: USER_B.toUpperCase(), key: 'aff_sub1' },
    counts(1, 3, 1),
  ],
  [
    'a Conversion ID stored as text',
    { search: '600103', key: 'conversion_id' },
    counts(1, 0, 0),
  ],
  [
    'a Conversion ID stored as a number',
    { search: '600104', key: 'conversion_id' },
    counts(0, 1, 0),
  ],
  [
    'a Conversion ID with spaces around it',
    { search: ' 600109 ', key: 'conversion_id' },
    counts(0, 0, 1),
  ],
  [
    'regex characters, read as plain text',
    { search: '.*', key: 'adv_sub1' },
    counts(0, 1, 0),
  ],
  ['a field no conversion has', { search: 'ORD', key: 'adv_sub2' }, ZERO],
  [
    'a search with no field picked, which it ignores',
    { search: 'ORD-A1' },
    ALL,
  ],
  ['a field with no search, which it ignores', { key: 'adv_sub1' }, ALL],
];

const MARKETS: Array<[string, AdminGeoAccess, Query, Counts]> = [
  [
    'head office picks Thailand, which keeps rows with no market',
    HQ_ACCESS,
    { market: 'TH' },
    counts(2, 3, 1),
  ],
  [
    'head office picks Vietnam in lower case',
    HQ_ACCESS,
    { market: 'vn' },
    counts(1, 1, 0),
  ],
  [
    'head office sends a market the list cannot read, which it drops',
    HQ_ACCESS,
    { market: 'THA' },
    ALL,
  ],
  ['head office sends a blank market', HQ_ACCESS, { market: '' }, ALL],
  [
    'a Vietnam and Philippines admin picks Vietnam',
    VN_AND_PH,
    { market: 'VN' },
    counts(1, 1, 0),
  ],
  [
    'a region admin picks Thailand',
    SEA_REGION,
    { market: 'th' },
    counts(2, 3, 1),
  ],
];

const FILTERS: Array<[string, Query]> = [
  ['no filter', {}],
  ['a member search', { search: USER_A, key: 'aff_sub1' }],
  [
    'a member search in capitals',
    { search: USER_B.toUpperCase(), key: 'aff_sub1' },
  ],
  [
    'a Conversion ID stored as text',
    { search: '600103', key: 'conversion_id' },
  ],
  [
    'a Conversion ID stored as a number',
    { search: '600104', key: 'conversion_id' },
  ],
  ['an order ID with regex characters', { search: '.*', key: 'adv_sub1' }],
  ['a search with no field picked', { search: 'ORD-A1' }],
  ['a field with no search', { key: 'adv_sub1' }],
  ['the Thai market', { market: 'TH' }],
  ['a lower-case market', { market: 'vn' }],
  ['a market the list cannot read', { market: 'THA' }],
  ['every filter at once', { search: 'ord-a', key: 'adv_sub1', market: 'TH' }],
];

const ACCESSES: Array<[string, AdminGeoAccess]> = [
  ['head office', HQ_ACCESS],
  ['a Thailand admin', TH_ONLY],
  ['a Vietnam and Philippines admin', VN_AND_PH],
  ['a region admin with Thailand', SEA_REGION],
  ['a region admin without Thailand', INDOCHINA_REGION],
  ['an admin with no country', NO_COUNTRIES],
];

describe('AdminService.conversionListSummary (#4361)', () => {
  it("puts each stored status in the frame the list's Status filter lists it under, and the rest in none", async () => {
    const { service, calls } = setup();

    const { summary } = await service.conversionListSummary({}, HQ_ACCESS, NOW);

    const counted = Object.fromEntries(
      calls.map(({ pipeline }) => {
        const match = pipeline[0].$match as Row;
        return [
          frameOf(match),
          ROWS.filter((row) => matches(row, match)).map(
            (row) => row.conversion_id,
          ),
        ];
      }),
    );
    expect(counted).toEqual({
      pending: [600101, 600102, '600103'],
      approved: [600104, 600105, 600106, 600107, 600108],
      rejected: [600109, 600110],
    });
    expect(summary.counts).toEqual(ALL);
  });

  it.each(ZEROS)(
    'counts zero and reads nothing for %s, as the list lists nothing',
    async (_label, access, query) => {
      const { service, conversionModel } = setup();

      const result = await service.conversionListSummary(query, access, NOW);

      expect(result).toEqual({
        summary: {
          counts: ZERO,
          totals: {},
          items: {},
          asOf: '2026-10-30T05:00:00.000Z',
        },
      });
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
      await expect(listRun(query, access, 'pending')).resolves.toEqual({
        total: 0,
        countPipeline: undefined,
      });
    },
  );

  it.each(SCOPES)(
    "counts in the admin's countries only: %s",
    async (_label, access, expected) => {
      const { service } = setup();

      const { summary } = await service.conversionListSummary({}, access, NOW);

      expect(summary.counts).toEqual(expected);
    },
  );

  it("reads three counts, each the list's own uncast $match and $count, bounded at 5 s, and nothing else", async () => {
    const { service, calls, feeRateModel } = setup();

    await service.conversionListSummary({}, HQ_ACCESS, NOW);

    expect(ADMIN_V2_SUMMARY_MAX_TIME_MS).toBe(5_000);
    expect(
      calls.map(({ pipeline, options }) => ({ pipeline, options })),
    ).toEqual([
      {
        pipeline: [
          { $match: { conversion_status: { $in: [/^\s*pending\s*$/i] } } },
          { $count: 'total' },
        ],
        options: { maxTimeMS: 5_000 },
      },
      {
        pipeline: [
          {
            $match: {
              conversion_status: {
                $in: [/^\s*approved\s*$/i, /^\s*paid\s*$/i],
              },
            },
          },
          { $count: 'total' },
        ],
        options: { maxTimeMS: 5_000 },
      },
      {
        pipeline: [
          { $match: { conversion_status: { $in: [/^\s*rejected\s*$/i] } } },
          { $count: 'total' },
        ],
        options: { maxTimeMS: 5_000 },
      },
    ]);
    for (const call of calls) expect(call.exec).toHaveBeenCalledTimes(1);
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
  });

  it('never reads the fee rate: with none set the list refuses, the counts still answer', async () => {
    const list = setup({ fee: null });
    await expect(
      list.service.getConversionAll(
        1,
        10,
        undefined,
        undefined,
        'pending',
        undefined,
        HQ_ACCESS,
      ),
    ).rejects.toMatchObject({ status: 400 });
    const { service, feeRateModel } = setup({ fee: null });

    const { summary } = await service.conversionListSummary({}, HQ_ACCESS, NOW);

    expect(summary.counts).toEqual(ALL);
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
  });

  it('fails the call when one count runs past its bound, never answering a zero', async () => {
    const { service, calls } = setup({ timeOut: 'approved' });

    await expect(
      service.conversionListSummary({}, HQ_ACCESS, NOW),
    ).rejects.toBe(TIMED_OUT);
    expect(calls).toHaveLength(3);
  });

  it.each(REFUSED)(
    "refuses %s with the list's 400 and reads nothing",
    async (_label, query, message) => {
      for (const access of [HQ_ACCESS, TH_ONLY]) {
        const { service, conversionModel } = setup();

        const refused = service.conversionListSummary(query, access, NOW);

        await expect(refused).rejects.toBeInstanceOf(BadRequestException);
        await expect(refused).rejects.toThrow(message);
        expect(conversionModel.aggregate).not.toHaveBeenCalled();
        const list = setup();
        await expect(
          list.service.getConversionAll(
            1,
            10,
            query.search,
            query.key,
            'pending',
            query.market,
            access,
          ),
        ).rejects.toThrow(message);
      }
    },
  );

  it.each(SEARCHES)(
    "follows the list's search: %s",
    async (_label, query, expected) => {
      const { service } = setup();

      const { summary } = await service.conversionListSummary(
        query,
        HQ_ACCESS,
        NOW,
      );

      expect(summary.counts).toEqual(expected);
    },
  );

  it('answers the one summary block: the three counts, empty totals and items, and when it counted', async () => {
    const { service } = setup();

    const result = await service.conversionListSummary({}, HQ_ACCESS, NOW);

    expect(result).toEqual({
      summary: {
        counts: { pending: 3, approved: 5, rejected: 2 },
        totals: {},
        items: {},
        asOf: '2026-10-30T05:00:00.000Z',
      },
    });
    expect(Object.keys(result.summary)).toEqual([
      'counts',
      'totals',
      'items',
      'asOf',
    ]);
    expect(Object.keys(result.summary.counts)).toEqual([
      'pending',
      'approved',
      'rejected',
    ]);
  });

  it('stamps the block with the time it counted when no time is given', async () => {
    const { service } = setup();
    const before = Date.now();

    const { summary } = await service.conversionListSummary({}, HQ_ACCESS);

    const after = Date.now();
    expect(Date.parse(summary.asOf)).toBeGreaterThanOrEqual(before);
    expect(Date.parse(summary.asOf)).toBeLessThanOrEqual(after);
  });

  it.each(MARKETS)(
    "follows the list's market: %s",
    async (_label, access, query, expected) => {
      const { service } = setup();

      const { summary } = await service.conversionListSummary(
        query,
        access,
        NOW,
      );

      expect(summary.counts).toEqual(expected);
    },
  );
});

describe("AdminService.conversionListSummary counts the list's rows (#4361)", () => {
  describe.each(ACCESSES)('as %s', (_who, access) => {
    it.each(FILTERS)(
      "counts each frame as the list's total for that status, for %s",
      async (_label, query) => {
        const lists = await Promise.all(
          FRAMES.map((frame) => listRun(query, access, frame)),
        );
        const { service, calls } = setup();

        const { summary } = await service.conversionListSummary(
          query,
          access,
          NOW,
        );

        expect(summary.counts).toEqual({
          pending: lists[0].total,
          approved: lists[1].total,
          rejected: lists[2].total,
        });
        expect(calls.map(({ pipeline }) => pipeline)).toEqual(
          lists.flatMap(({ countPipeline }) =>
            countPipeline ? [countPipeline] : [],
          ),
        );
      },
    );
  });
});
