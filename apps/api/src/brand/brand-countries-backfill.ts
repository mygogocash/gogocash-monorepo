/**
 * #4365 (BE-26) backfill, the second step of expand, backfill, switch
 * readers, contract: give each brand that never had a country list
 * (`Brand.countries`) one from its programs.
 *
 * - A worldwide brand (`is_global`) gets the empty list (worldwide).
 * - Any other brand gets its default country first, then its programs'
 *   countries in code order. Only codes the country registry holds are kept;
 *   availability markers (INTERNATIONAL, GLOBAL) and unknown codes are
 *   dropped and counted.
 * - A brand with no country to give is skipped: the empty list would make it
 *   worldwide.
 *
 * Only brands with no list are read and written, each with a guarded
 * `updateOne` (`countries: { $exists: false }`), so a list an admin set is
 * never overwritten and a re-run writes nothing new. Run through
 * `scripts/backfill-brand-countries.ts`; dry run by default.
 */
import type { Types } from 'mongoose';

import { tokensFromOffer } from 'src/admin/scope/admin-geo-scope';
import { toIso2Server } from 'src/utils/country';

export type BrandCountriesBackfillOptions = {
  apply: boolean;
  /** Brands read per page (default 200). */
  pageSize?: number;
};

export function parseBrandCountriesBackfillOptions(
  argv: readonly string[],
): BrandCountriesBackfillOptions {
  // `--dry-run` beats `--apply`: a contradictory command must not write.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

type BackfillBrand = {
  _id?: unknown;
  brand_name?: unknown;
  is_global?: unknown;
  default_country?: unknown;
};

type BackfillProgram = {
  brand_id?: unknown;
  countries_iso?: readonly string[] | null;
  countries?: string | null;
};

/**
 * The list a brand gets, or `countries: null` when it has none to give.
 * `dropped` names the program tokens left out, for the report.
 */
export function brandCountriesFromPrograms(
  brand: BackfillBrand,
  programs: readonly BackfillProgram[],
  registry: ReadonlySet<string>,
): { countries: string[] | null; dropped: string[] } {
  if (brand.is_global === true) return { countries: [], dropped: [] };
  const dropped = new Set<string>();
  const fromPrograms = new Set<string>();
  for (const program of programs) {
    for (const token of tokensFromOffer(program)) {
      const code = toIso2Server(token);
      if (registry.has(code)) fromPrograms.add(code);
      else if (code) dropped.add(code);
    }
  }
  const first =
    typeof brand.default_country === 'string'
      ? toIso2Server(brand.default_country)
      : '';
  const countries = [
    ...(registry.has(first) ? [first] : []),
    ...[...fromPrograms].filter((code) => code !== first).sort(),
  ];
  return {
    countries: countries.length > 0 ? countries : null,
    dropped: [...dropped].sort(),
  };
}

type Query<T> = {
  sort(spec: Record<string, 1 | -1>): Query<T>;
  limit(n: number): Query<T>;
  select(fields: string): Query<T>;
  lean(): Query<T>;
  exec(): Promise<T>;
};

export type BrandCountriesBackfillDeps = {
  brandModel: {
    find(filter: Record<string, unknown>): Query<BackfillBrand[]>;
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount?: number }>;
  };
  offerModel: {
    find(
      filter: Record<string, unknown>,
    ): Omit<Query<BackfillProgram[]>, 'sort' | 'limit'>;
  };
  /** ISO-2 codes from the country registry. */
  registry: ReadonlySet<string>;
};

export type BrandCountriesBackfillReport = {
  apply: boolean;
  /** Brands with no list. */
  scanned: number;
  /** Brands a list was found for (worldwide included). */
  would_write: number;
  written: number;
  /** Given the empty list (worldwide). */
  worldwide: number;
  /** No country to give: left without a list. */
  skipped_no_country: number;
  /** Set by someone else between the read and the write: left alone. */
  raced: number;
  /** Program tokens left out, with how many brands had each. */
  dropped: Record<string, number>;
  /** The first 20 lists found. */
  samples: Array<{ brand_id: string; brand_name: string; countries: string[] }>;
};

const NO_LIST = { countries: { $exists: false } };

export async function runBrandCountriesBackfill(
  deps: BrandCountriesBackfillDeps,
  options: BrandCountriesBackfillOptions,
): Promise<BrandCountriesBackfillReport> {
  const pageSize = Math.max(1, Math.trunc(options.pageSize ?? 200));
  const report: BrandCountriesBackfillReport = {
    apply: options.apply,
    scanned: 0,
    would_write: 0,
    written: 0,
    worldwide: 0,
    skipped_no_country: 0,
    raced: 0,
    dropped: {},
    samples: [],
  };
  let after: unknown;
  for (;;) {
    const brands = await deps.brandModel
      .find(after === undefined ? NO_LIST : { ...NO_LIST, _id: { $gt: after } })
      .sort({ _id: 1 })
      .limit(pageSize)
      .select('_id brand_name is_global default_country')
      .lean()
      .exec();
    if (brands.length === 0) break;
    after = brands[brands.length - 1]._id;
    const programs = await deps.offerModel
      .find({ brand_id: { $in: brands.map((brand) => brand._id) } })
      .select('brand_id countries_iso countries')
      .lean()
      .exec();
    for (const brand of brands) {
      report.scanned += 1;
      const own = programs.filter(
        (program) => String(program.brand_id) === String(brand._id),
      );
      const { countries, dropped } = brandCountriesFromPrograms(
        brand,
        own,
        deps.registry,
      );
      for (const code of dropped) {
        report.dropped[code] = (report.dropped[code] ?? 0) + 1;
      }
      if (countries === null) {
        report.skipped_no_country += 1;
        continue;
      }
      report.would_write += 1;
      if (countries.length === 0) report.worldwide += 1;
      if (report.samples.length < 20) {
        report.samples.push({
          brand_id: String(brand._id),
          brand_name:
            typeof brand.brand_name === 'string' ? brand.brand_name : '',
          countries,
        });
      }
      if (!options.apply) continue;
      const result = await deps.brandModel.updateOne(
        { _id: brand._id as Types.ObjectId, ...NO_LIST },
        { $set: { countries } },
      );
      if ((result.modifiedCount ?? 0) > 0) report.written += 1;
      else report.raced += 1;
    }
    if (brands.length < pageSize) break;
  }
  return report;
}
