import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { SEEDED_COUNTRY_CODES } from '@gogocash/contracts';
import { Types } from 'mongoose';

import {
  brandCountriesFromPrograms,
  countryRegistryFromRows,
  parseBrandCountriesBackfillOptions,
  runBrandCountriesBackfill,
} from './brand-countries-backfill';
import { MongoBrandCountriesAdapter } from './brand-countries.mongo.adapter';

/*
 * #4365 (BE-26) backfill: a brand that never had a country list gets one
 * from its programs. Worldwide (`is_global`) brands, and brands with a
 * program sold in every market, get the empty list; any other brand gets its
 * default country first, then its programs' countries in code order,
 * registry codes only. A brand with no country to give is skipped, never made
 * worldwide. Only brands with no list are touched, so a list an admin set is
 * never overwritten and a re-run writes nothing new. Each write records one
 * Platform activity event in its transaction.
 */

const REGISTRY = new Set(['LA', 'PH', 'SG', 'TH', 'VN']);

describe('brandCountriesFromPrograms (#4365)', () => {
  it('gives a worldwide brand the empty list', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: true, default_country: 'Thailand' },
        [{ countries_iso: ['TH'] }],
        REGISTRY,
      ),
    ).toEqual({ countries: [], dropped: [] });
  });

  it('puts the default country first, then the program countries in code order', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: false, default_country: 'Thailand' },
        [
          { countries_iso: ['VN', 'TH'] },
          { countries: 'Philippines, Laos' },
          { countries_iso: ['VN'] },
        ],
        REGISTRY,
      ),
    ).toEqual({ countries: ['TH', 'LA', 'PH', 'VN'], dropped: [] });
  });

  it('drops codes the registry does not hold, and says which', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: false },
        [{ countries_iso: ['TH', 'US'] }],
        REGISTRY,
      ),
    ).toEqual({ countries: ['TH'], dropped: ['US'] });
  });

  // Review round 1, finding 5: by the #728 and #2186 rule such a program is
  // sold in every market, so the brand is worldwide, never just its default.
  it.each([
    [{ countries_iso: ['TH', 'INTERNATIONAL'] }],
    [{ countries_iso: ['GLOBAL'] }],
    [{ countries: 'International' }],
    [{ countries_iso: ['VN'], is_global: true }],
  ])(
    'gives the empty list (worldwide) to a brand whose program %j is sold in every market',
    (program) => {
      expect(
        brandCountriesFromPrograms(
          { is_global: false, default_country: 'Thailand' },
          [{ countries_iso: ['TH'] }, program],
          REGISTRY,
        ),
      ).toEqual({ countries: [], dropped: [] });
    },
  );

  // Review round 4, finding L1 (mutant R4-29): a default country the registry
  // does not hold is left out like an unknown program code, so the backfill
  // never writes a code the PUT route refuses and the picker cannot show, and
  // the report names it.
  it.each([
    ['Malaysia', 'MY'],
    ['Atlantis', 'ATLANTIS'],
  ])(
    'leaves out a default country %j the registry does not hold, and says which',
    (defaultCountry, code) => {
      expect(
        brandCountriesFromPrograms(
          { is_global: false, default_country: defaultCountry },
          [{ countries_iso: ['VN', 'TH'] }],
          REGISTRY,
        ),
      ).toEqual({ countries: ['TH', 'VN'], dropped: [code] });
    },
  );

  it('gives nothing to a brand whose only country is a default the registry does not hold, and says which', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: false, default_country: 'Malaysia' },
        [],
        REGISTRY,
      ),
    ).toEqual({ countries: null, dropped: ['MY'] });
  });

  it('gives nothing (not worldwide) to a brand with no country', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: false },
        [{ countries_iso: ['US'] }],
        REGISTRY,
      ),
    ).toEqual({ countries: null, dropped: ['US'] });
  });
});

// Review round 5, finding L4 (mutants R5-28, R5-29): the registry the script
// keeps codes from, read as `CountriesService.list` reads it. Always the
// seeded countries, or codes not in upper case, would drop every code the
// collection adds, seen only in `dropped`.
describe('countryRegistryFromRows (#4365)', () => {
  it("given the collection's rows > then it is their codes in upper case, not the seeded countries", () => {
    const registry = countryRegistryFromRows([{ iso2: 'TH' }, { iso2: 'my' }]);

    expect([...registry].sort()).toEqual(['MY', 'TH']);
  });

  it('given no rows yet > then it is the seeded countries', () => {
    expect([...countryRegistryFromRows([])].sort()).toEqual(
      [...SEEDED_COUNTRY_CODES].sort(),
    );
  });

  it('given a row with no two-letter code > then it adds no code, so a brand with no default country is never given an empty one', () => {
    const registry = countryRegistryFromRows([
      { iso2: 'TH' },
      {},
      { iso2: null },
      { iso2: '  ' },
    ]);

    expect([...registry]).toEqual(['TH']);
    expect(
      brandCountriesFromPrograms(
        { is_global: false },
        [{ countries_iso: ['TH'] }],
        registry,
      ),
    ).toEqual({ countries: ['TH'], dropped: [] });
  });

  it('given registry rows > then the backfill keeps a code only the collection holds', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: false, default_country: 'Malaysia' },
        [{ countries_iso: ['VN'] }],
        countryRegistryFromRows([{ iso2: 'my' }, { iso2: 'VN' }]),
      ),
    ).toEqual({ countries: ['MY', 'VN'], dropped: [] });
  });
});

describe('parseBrandCountriesBackfillOptions (#4365)', () => {
  it('is a dry run unless --apply is passed, and --dry-run wins', () => {
    expect(parseBrandCountriesBackfillOptions([])).toEqual({ apply: false });
    expect(parseBrandCountriesBackfillOptions(['--apply'])).toEqual({
      apply: true,
    });
    expect(
      parseBrandCountriesBackfillOptions(['--apply', '--dry-run']),
    ).toEqual({ apply: false });
  });
});

describe('scripts/backfill-brand-countries.ts apply guard (#4365)', () => {
  function run(args: string[], mongoUri: string) {
    return spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/backfill-brand-countries.ts',
        ...args,
      ],
      {
        cwd: path.resolve(__dirname, '../..'),
        env: { ...process.env, MONGO_URI: mongoUri },
        encoding: 'utf8',
      },
    );
  }
  const URI = 'mongodb://127.0.0.1:1/none?serverSelectionTimeoutMS=500';
  const REFUSAL =
    '[backfill-brand-countries] Apply requires --confirm-target=127.0.0.1:1/none.';

  it.each([[['--apply']], [['--apply', '--confirm-target=127.0.0.1:1/other']]])(
    'given %j > then it refuses before it connects',
    (args) => {
      const result = run(args, URI);

      expect({
        status: result.status,
        // The refusal line, or the whole stderr when the refusal is missing.
        refusal: result.stderr.includes(REFUSAL) ? REFUSAL : result.stderr,
        announcedApply: result.stdout.includes('mode: APPLY'),
      }).toEqual({ status: 1, refusal: REFUSAL, announcedApply: false });
    },
  );

  it('given --apply and a MONGO_URI with no database > then it refuses, and keeps the password out', () => {
    const result = run(
      ['--apply', '--confirm-target=127.0.0.1:1/test'],
      'mongodb://backfill-user:s3cr3t-pass@127.0.0.1:1/?serverSelectionTimeoutMS=500',
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Apply requires MONGO_URI to include an explicit database name',
    );
    expect(result.stdout).not.toContain('mode: APPLY');
    expect(`${result.stdout}${result.stderr}`).not.toContain('s3cr3t-pass');
  });
});

function models(
  brands: Array<Record<string, unknown>>,
  programs: Array<Record<string, unknown>>,
) {
  const brandFind = jest.fn((filter: Record<string, unknown>) => {
    const afterId = (filter._id as { $gt?: Types.ObjectId } | undefined)?.$gt;
    const rows = brands.filter(
      (brand) =>
        !Array.isArray(brand.countries) &&
        (!afterId || String(brand._id) > String(afterId)),
    );
    const query = {
      sort: jest.fn(() => query),
      limit: jest.fn((n: number) => {
        rows.splice(n);
        return query;
      }),
      select: jest.fn(() => query),
      lean: jest.fn(() => query),
      exec: jest.fn(async () => rows),
    };
    return query;
  });
  const updateOne = jest.fn(
    async (
      _filter: Record<string, unknown>,
      _update: Record<string, unknown>,
      _options?: { session?: unknown },
    ) => ({ modifiedCount: 1 }),
  );
  const offerFind = jest.fn((filter: { brand_id: { $in: unknown[] } }) => {
    const ids = filter.brand_id.$in.map(String);
    return {
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn(async () =>
        programs.filter((program) => ids.includes(String(program.brand_id))),
      ),
    };
  });
  // A transaction: activity rows written in it are kept only when the work
  // finishes; a throw rolls them back.
  const committed: Array<Record<string, unknown>> = [];
  const runInTransaction = jest.fn(
    async (work: (session: unknown) => Promise<void>) => {
      // An open transaction, as `mongoTokenFor` reads it (#6464 Part 3).
      const session = {
        pending: [] as Array<Record<string, unknown>>,
        transaction: { isActive: true },
      };
      await work(session);
      committed.push(...session.pending);
    },
  );
  const activity = {
    insertOne: jest.fn(
      async (doc: Record<string, unknown>, options?: { session?: unknown }) => {
        const session = options?.session as
          { pending: Array<Record<string, unknown>> } | undefined;
        if (!session)
          throw new Error('activity row written outside the transaction');
        session.pending.push(doc);
      },
    ),
  };
  return {
    brandModel: { find: brandFind, updateOne },
    offerModel: { find: offerFind },
    activity,
    runInTransaction,
    committed,
  };
}

const RUN = {
  id: 'brand-countries-20261103T000000Z',
  at: new Date('2026-11-03T00:00:00.000Z'),
};

describe('runBrandCountriesBackfill (#4365)', () => {
  const shopee = new Types.ObjectId('665f0c0ffee00000000b1001');
  const agoda = new Types.ObjectId('665f0c0ffee00000000b1002');
  const empty = new Types.ObjectId('665f0c0ffee00000000b1003');
  const set = new Types.ObjectId('665f0c0ffee00000000b1004');
  const brands = [
    { _id: shopee, brand_name: 'Shopee', default_country: 'Thailand' },
    { _id: agoda, brand_name: 'Agoda', is_global: true },
    { _id: empty, brand_name: 'Nowhere' },
    { _id: set, brand_name: 'Set', countries: ['VN'] },
  ];
  const programs = [
    { brand_id: shopee, countries_iso: ['VN'] },
    { brand_id: set, countries_iso: ['TH'] },
  ];
  const deps = (m: ReturnType<typeof models>) => ({
    port: new MongoBrandCountriesAdapter(
      m.brandModel as never,
      m.offerModel as never,
    ),
    activity: m.activity,
    runInTransaction: m.runInTransaction,
    registry: REGISTRY,
    run: RUN,
  });

  it('writes nothing on a dry run and reports what it would write', async () => {
    const m = models(brands, programs);

    const report = await runBrandCountriesBackfill(deps(m), { apply: false });

    expect(m.brandModel.updateOne).not.toHaveBeenCalled();
    expect(m.activity.insertOne).not.toHaveBeenCalled();
    expect(m.runInTransaction).not.toHaveBeenCalled();
    expect(report).toMatchObject({
      apply: false,
      scanned: 3,
      would_write: 2,
      written: 0,
      worldwide: 1,
      worldwide_from_programs: 0,
      skipped_no_country: 1,
    });
    expect(report.samples).toEqual(
      expect.arrayContaining([
        {
          brand_id: String(shopee),
          brand_name: 'Shopee',
          countries: ['TH', 'VN'],
        },
        { brand_id: String(agoda), brand_name: 'Agoda', countries: [] },
      ]),
    );
  });

  it('on apply writes only brands still without a list, one guarded update each', async () => {
    const m = models(brands, programs);

    const report = await runBrandCountriesBackfill(deps(m), { apply: true });

    expect(report).toMatchObject({ written: 2, skipped_no_country: 1 });
    expect(m.brandModel.updateOne).toHaveBeenCalledTimes(2);
    expect(m.brandModel.updateOne).toHaveBeenCalledWith(
      { _id: shopee, countries: { $exists: false } },
      { $set: { countries: ['TH', 'VN'] } },
      { session: expect.anything() },
    );
    expect(m.brandModel.updateOne).toHaveBeenCalledWith(
      { _id: agoda, countries: { $exists: false } },
      { $set: { countries: [] } },
      { session: expect.anything() },
    );
    expect(m.brandModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ countries: { $exists: false } }),
    );
  });

  // Review round 1, finding 9: every write leaves a Platform activity row.
  it('on apply records one system activity event per brand written, in the write transaction', async () => {
    const m = models(brands, programs);

    await runBrandCountriesBackfill(deps(m), { apply: true });

    expect(m.runInTransaction).toHaveBeenCalledTimes(2);
    expect(m.committed).toHaveLength(2);
    expect(m.committed).toEqual(
      expect.arrayContaining([
        {
          occurred_at: RUN.at,
          actor_type: 'system',
          actor_id: 'script:backfill-brand-countries',
          actor_label: 'Brand countries backfill (#4365)',
          action: 'brand.countries.updated',
          entity_type: 'brand',
          entity_id: String(shopee),
          summary: 'Set the brand countries to TH, VN (was not set)',
          metadata: {
            market: ['TH', 'VN'],
            scope_kind: 'hq',
            brand_name: 'Shopee',
            countries_before: null,
            countries: ['TH', 'VN'],
            worldwide: false,
            run_id: RUN.id,
            script: 'backfill-brand-countries',
          },
        },
        expect.objectContaining({
          entity_id: String(agoda),
          summary: 'Set the brand countries to worldwide (was not set)',
          metadata: expect.objectContaining({ countries: [], worldwide: true }),
        }),
      ]),
    );
  });

  it('counts a brand an admin set in between as not written, and leaves no activity row for it', async () => {
    const m = models(brands, programs);
    m.brandModel.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });

    const report = await runBrandCountriesBackfill(deps(m), { apply: true });

    expect(report).toMatchObject({ written: 1, raced: 1 });
    expect(m.committed).toHaveLength(1);
  });

  it('stops, writing nothing for that brand, when its activity row cannot be written', async () => {
    const m = models(brands, programs);
    m.activity.insertOne.mockRejectedValueOnce(
      new Error('activity store down'),
    );

    await expect(
      runBrandCountriesBackfill(deps(m), { apply: true }),
    ).rejects.toThrow('activity store down');
    expect(m.brandModel.updateOne).not.toHaveBeenCalled();
  });

  // Review round 1, finding 5.
  it('reports the brands made worldwide by a program sold in every market', async () => {
    const klook = new Types.ObjectId('665f0c0ffee00000000b1005');
    const m = models(
      [{ _id: klook, brand_name: 'Klook', default_country: 'Thailand' }],
      [{ brand_id: klook, countries_iso: ['TH', 'INTERNATIONAL'] }],
    );

    const report = await runBrandCountriesBackfill(deps(m), { apply: true });

    expect(report).toMatchObject({
      would_write: 1,
      written: 1,
      worldwide: 1,
      worldwide_from_programs: 1,
    });
    expect(m.brandModel.updateOne).toHaveBeenCalledWith(
      { _id: klook, countries: { $exists: false } },
      { $set: { countries: [] } },
      { session: expect.anything() },
    );
  });

  // Review round 4, finding L1: the dry run shows a default country it
  // leaves out, as it shows an unknown program code.
  it('counts a default country the registry does not hold in the dry run report', async () => {
    const lazada = new Types.ObjectId('665f0c0ffee00000000b1006');
    const zalora = new Types.ObjectId('665f0c0ffee00000000b1007');
    const m = models(
      [
        { _id: lazada, brand_name: 'Lazada', default_country: 'Malaysia' },
        { _id: zalora, brand_name: 'Zalora', default_country: 'Malaysia' },
      ],
      [
        { brand_id: lazada, countries_iso: ['TH', 'US'] },
        { brand_id: zalora, countries_iso: ['MY'] },
      ],
    );

    const report = await runBrandCountriesBackfill(deps(m), { apply: false });

    expect(report).toMatchObject({
      scanned: 2,
      would_write: 1,
      skipped_no_country: 1,
      dropped: { MY: 2, US: 1 },
    });
    expect(report.samples).toEqual([
      { brand_id: String(lazada), brand_name: 'Lazada', countries: ['TH'] },
    ]);
  });

  it('pages through the brands by id', async () => {
    const m = models(brands, programs);

    const report = await runBrandCountriesBackfill(deps(m), {
      apply: false,
      pageSize: 1,
    });

    expect(report.scanned).toBe(3);
    expect(m.brandModel.find.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
