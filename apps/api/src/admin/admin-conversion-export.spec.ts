import { BadRequestException, HttpException } from '@nestjs/common';
import {
  ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS,
  ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
} from '@gogocash/contracts';

import { AdminService } from './admin.service';
import {
  CONVERSION_EXPORT_MARKET_MESSAGE,
  CONVERSION_EXPORT_PROJECTION,
  renderConversionCsv,
} from './conversion-export';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';

/*
 * #4364 (BE-23): the conversion export reads what the list reads. Each test
 * runs the real list (`getConversionAll`) and the real export against the
 * same fake collection and compares the `$match` they send, so the file can
 * never use other filters or other countries than the list. The export adds
 * its own guards: a market it cannot read is refused (the list drops it),
 * and more than 10,000 matches are refused, never cut.
 */

type Pipeline = Array<Record<string, unknown>>;
type Query = {
  search?: string;
  key?: string;
  status?: string;
  market?: string;
};

const FEE = { system: 20, max_cap: 300 };
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN_AND_PH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN', 'PH'] },
  countrySet: ['VN', 'PH'],
};
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN', 'MY', 'ID', 'PH', 'SG'],
};
const NO_COUNTRIES: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const ROW = {
  conversion_id: 600101,
  datetime_conversion: new Date('2026-10-27T08:15:00.000Z'),
  offer_name: 'Shopee TH',
  offer_id: 5005,
  merchant_id: 103851,
  market: 'TH',
  aff_sub1: 'user_id:665f0c0ffee0000000000001',
  adv_sub1: '250927ABCD1234',
  currency: 'THB',
  sale_amount: 1290.5,
  payout: 64.52,
  payoutNew: 51.61,
  conversion_status: 'paid',
};

/**
 * A service over fake collections. `aggregate` answers a `$count` pipeline
 * with `count` matches and any other pipeline with `rows`; every pipeline is
 * recorded.
 */
function setup(
  options: {
    count?: number;
    rows?: Array<Record<string, unknown>>;
    fee?: typeof FEE | null;
  } = {},
) {
  const pipelines: Pipeline[] = [];
  const rows = options.rows ?? [ROW];
  const count = options.count ?? rows.length;
  const conversionModel = {
    aggregate: jest.fn((pipeline: Pipeline) => {
      pipelines.push(pipeline);
      const counting = pipeline.some((stage) => '$count' in stage);
      return {
        exec: async () => (counting ? (count ? [{ total: count }] : []) : rows),
      };
    }),
  };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      exec: async () => (options.fee === undefined ? FEE : options.fee),
    })),
  };
  const service = Object.create(AdminService.prototype) as AdminService;
  Object.assign(service as unknown as Record<string, unknown>, {
    conversionModel,
    feeRateModel,
  });
  return { service, conversionModel, feeRateModel, pipelines };
}

/**
 * The `$match` of the list's row read for these filters and this admin, or
 * undefined when the list reads nothing (a market outside the admin's
 * countries).
 */
async function listMatch(query: Query, access: AdminGeoAccess) {
  const { service, pipelines } = setup();
  await service.getConversionAll(
    1,
    10,
    query.search,
    query.key,
    query.status,
    query.market,
    access,
  );
  return pipelines[0]?.[0].$match;
}

const FILTERS: Array<[string, Query]> = [
  ['no filter', {}],
  ['a member search', { search: '665f0c0ffee0000000000001', key: 'aff_sub1' }],
  ['a Conversion ID search', { search: '600101', key: 'conversion_id' }],
  ['an order ID search', { search: 'ABCD', key: 'adv_sub1' }],
  ['a search with no field picked', { search: 'ABCD' }],
  ['the approved status', { status: 'approved' }],
  ['the paid status', { status: 'paid' }],
  ['the pending status', { status: 'Pending' }],
  ['the Thai market', { market: 'TH' }],
  ['a lower-case market', { market: 'vn' }],
  [
    'every filter at once',
    { search: 'ABCD', key: 'adv_sub2', status: 'rejected', market: 'TH' },
  ],
];
const ACCESSES: Array<[string, AdminGeoAccess]> = [
  ['head office', HQ_ACCESS],
  ['a Thailand admin', TH_ONLY],
  ['a Vietnam and Philippines admin', VN_AND_PH],
  ['a region admin', SEA_REGION],
];

describe('AdminService.exportConversionList (#4364)', () => {
  describe.each(ACCESSES)('as %s', (_who, access) => {
    it.each(FILTERS)(
      "matches exactly the list's rows for %s",
      async (_label, query) => {
        const expected = await listMatch(query, access);
        const { service, pipelines } = setup();

        const { csv } = await service.exportConversionList(query, access);

        if (expected === undefined) {
          expect(pipelines).toHaveLength(0);
          expect(csv).toBe(renderConversionCsv([]));
          return;
        }
        expect(pipelines).toHaveLength(2);
        for (const pipeline of pipelines) {
          expect(pipeline[0]).toEqual({ $match: expected });
        }
      },
    );
  });

  it("holds a country admin's file to their countries", async () => {
    const { service, pipelines } = setup();

    await service.exportConversionList({}, VN_AND_PH);

    expect(pipelines[1][0]).toEqual({
      $match: { market: { $in: ['VN', 'PH'] } },
    });
  });

  it("narrows a country admin's market choice inside their countries", async () => {
    const { service, pipelines } = setup();

    await service.exportConversionList({ market: 'VN' }, VN_AND_PH);

    expect(pipelines[1][0]).toEqual({
      $match: {
        $and: [{ market: 'VN' }, { market: { $in: ['VN', 'PH'] } }],
      },
    });
  });

  it.each([
    ['a market outside their countries', { market: 'TH' }, VN_AND_PH],
    ['no country assignment', {}, NO_COUNTRIES],
    ['no country assignment and a market', { market: 'TH' }, NO_COUNTRIES],
  ])(
    'answers a header-only file and reads nothing for %s',
    async (_label, query, access) => {
      const { service, conversionModel, feeRateModel } = setup();

      await expect(
        service.exportConversionList(query, access),
      ).resolves.toEqual({ csv: renderConversionCsv([]), rowCount: 0 });
      expect(conversionModel.aggregate).not.toHaveBeenCalled();
      expect(feeRateModel.findOne).not.toHaveBeenCalled();
    },
  );

  it.each(['THA', 'T', 'T1', '12', 'TH,VN', 'Thailand', 'ไทย'])(
    'refuses the unreadable market %p with a 400 and reads nothing, where the list would drop it',
    async (market) => {
      for (const access of [HQ_ACCESS, TH_ONLY]) {
        const { service, conversionModel } = setup();

        const refused = service.exportConversionList({ market }, access);

        await expect(refused).rejects.toBeInstanceOf(BadRequestException);
        await expect(refused).rejects.toThrow(CONVERSION_EXPORT_MARKET_MESSAGE);
        expect(conversionModel.aggregate).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['', '   '])(
    'reads a blank market (%p) as every market the admin may see, like the list',
    async (market) => {
      const hq = setup();
      await hq.service.exportConversionList({ market }, HQ_ACCESS);
      expect(hq.pipelines[1][0]).toEqual({ $match: {} });

      const country = setup();
      await country.service.exportConversionList({ market }, VN_AND_PH);
      expect(country.pipelines[1][0]).toEqual({
        $match: { market: { $in: ['VN', 'PH'] } },
      });
    },
  );

  it('refuses a search field the list does not have, like the list', async () => {
    const { service, conversionModel } = setup();

    await expect(
      service.exportConversionList(
        { search: 'ann@example.com', key: 'email' },
        HQ_ACCESS,
      ),
    ).rejects.toThrow('The search key you provided is not valid.');
    expect(conversionModel.aggregate).not.toHaveBeenCalled();
  });

  it(`refuses more than ${ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS} matches with the agreed 400, before reading a row`, async () => {
    const { service, pipelines, feeRateModel } = setup({
      count: ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS + 1,
    });

    const refused = service.exportConversionList({}, HQ_ACCESS);

    await expect(refused).rejects.toBeInstanceOf(BadRequestException);
    await expect(refused).rejects.toThrow(
      ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
    );
    expect(pipelines).toHaveLength(1);
    expect(pipelines[0]).toEqual([{ $match: {} }, { $count: 'total' }]);
    expect(feeRateModel.findOne).not.toHaveBeenCalled();
  });

  it(`writes all ${ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS} rows at the cap`, async () => {
    const rows = Array.from(
      { length: ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS },
      (_, index) => ({ ...ROW, conversion_id: index + 1 }),
    );
    const { service } = setup({ rows });

    const { csv, rowCount } = await service.exportConversionList({}, HQ_ACCESS);

    expect(rowCount).toBe(ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS);
    expect(csv).toBe(renderConversionCsv(rows));
  });

  it('refuses, never cuts, when more rows arrive between the count and the read', async () => {
    const rows = Array.from(
      { length: ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS + 1 },
      (_, index) => ({ ...ROW, conversion_id: index + 1 }),
    );
    const { service } = setup({
      count: ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS,
      rows,
    });

    await expect(service.exportConversionList({}, HQ_ACCESS)).rejects.toThrow(
      ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE,
    );
  });

  it("reads newest first, one past the cap, with the list's offer join and member cashback, and only the export's fields", async () => {
    const list = setup();
    await list.service.getConversionAll(
      1,
      10,
      undefined,
      undefined,
      undefined,
      undefined,
      HQ_ACCESS,
    );
    const listRead = list.pipelines[0];
    const { service, pipelines } = setup();

    await service.exportConversionList({}, HQ_ACCESS);

    const read = pipelines[1];
    expect(read.slice(1, 3)).toEqual([
      { $sort: { datetime_conversion: -1 } },
      { $limit: ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS + 1 },
    ]);
    expect(read.some((stage) => '$skip' in stage)).toBe(false);
    // The list: $match, $sort, $skip, $limit, then the join and the payout
    // stages, then its own projection.
    expect(listRead[1]).toEqual({ $sort: { datetime_conversion: -1 } });
    expect(read.slice(3, -1)).toEqual(listRead.slice(4, -1));
    expect(read.slice(3, -1).length).toBeGreaterThan(2);
    expect(read[read.length - 1]).toEqual({
      $project: CONVERSION_EXPORT_PROJECTION,
    });
  });

  it('answers the rows as the CSV file and counts them', async () => {
    const newer = { ...ROW, conversion_id: 2 };
    const older = { ...ROW, conversion_id: 1, conversion_status: 'pending' };
    const { service } = setup({ rows: [newer, older] });

    await expect(service.exportConversionList({}, HQ_ACCESS)).resolves.toEqual({
      csv: renderConversionCsv([newer, older]),
      rowCount: 2,
    });
  });

  it("refuses with the list's 400 when no fee rate is set, since member cashback cannot be read", async () => {
    const { service } = setup({ fee: null });

    const refused = service.exportConversionList({}, HQ_ACCESS);

    await expect(refused).rejects.toBeInstanceOf(HttpException);
    await expect(refused).rejects.toMatchObject({ status: 400 });
  });
});
