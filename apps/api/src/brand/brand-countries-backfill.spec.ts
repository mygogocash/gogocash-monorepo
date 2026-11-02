import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { Types } from 'mongoose';

import {
  brandCountriesFromPrograms,
  parseBrandCountriesBackfillOptions,
  runBrandCountriesBackfill,
} from './brand-countries-backfill';

/*
 * #4365 (BE-26) backfill: a brand that never had a country list gets one
 * from its programs. Worldwide (`is_global`) brands get the empty list; any
 * other brand gets its default country first, then its programs' countries
 * in code order, registry codes only. A brand with no country to give is
 * skipped, never made worldwide. Only brands with no list are touched, so a
 * list an admin set is never overwritten and a re-run writes nothing new.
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

  it('drops availability markers and codes the registry does not hold, and says which', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: false },
        [{ countries_iso: ['TH', 'INTERNATIONAL', 'US'] }],
        REGISTRY,
      ),
    ).toEqual({ countries: ['TH'], dropped: ['INTERNATIONAL', 'US'] });
  });

  it('gives nothing (not worldwide) to a brand with no country', () => {
    expect(
      brandCountriesFromPrograms(
        { is_global: false },
        [{ countries_iso: ['GLOBAL'] }],
        REGISTRY,
      ),
    ).toEqual({ countries: null, dropped: ['GLOBAL'] });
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
  const updateOne = jest.fn(async () => ({ modifiedCount: 1 }));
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
  return {
    brandModel: { find: brandFind, updateOne },
    offerModel: { find: offerFind },
  };
}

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

  it('writes nothing on a dry run and reports what it would write', async () => {
    const { brandModel, offerModel } = models(brands, programs);

    const report = await runBrandCountriesBackfill(
      { brandModel, offerModel, registry: REGISTRY },
      { apply: false },
    );

    expect(brandModel.updateOne).not.toHaveBeenCalled();
    expect(report).toMatchObject({
      apply: false,
      scanned: 3,
      would_write: 2,
      written: 0,
      worldwide: 1,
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
    const { brandModel, offerModel } = models(brands, programs);

    const report = await runBrandCountriesBackfill(
      { brandModel, offerModel, registry: REGISTRY },
      { apply: true },
    );

    expect(report).toMatchObject({ written: 2, skipped_no_country: 1 });
    expect(brandModel.updateOne).toHaveBeenCalledTimes(2);
    expect(brandModel.updateOne).toHaveBeenCalledWith(
      { _id: shopee, countries: { $exists: false } },
      { $set: { countries: ['TH', 'VN'] } },
    );
    expect(brandModel.updateOne).toHaveBeenCalledWith(
      { _id: agoda, countries: { $exists: false } },
      { $set: { countries: [] } },
    );
    expect(brandModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ countries: { $exists: false } }),
    );
  });

  it('counts a brand an admin set in between as not written', async () => {
    const { brandModel, offerModel } = models(brands, programs);
    brandModel.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });

    const report = await runBrandCountriesBackfill(
      { brandModel, offerModel, registry: REGISTRY },
      { apply: true },
    );

    expect(report).toMatchObject({ written: 1, raced: 1 });
  });

  it('pages through the brands by id', async () => {
    const { brandModel, offerModel } = models(brands, programs);

    const report = await runBrandCountriesBackfill(
      { brandModel, offerModel, registry: REGISTRY },
      { apply: false, pageSize: 1 },
    );

    expect(report.scanned).toBe(3);
    expect(brandModel.find.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
