import mongoose from 'mongoose';
/**
 * #4365 (BE-26) backfill, the second step of expand, backfill, switch
 * readers, contract: give each brand that never had a country list
 * (`Brand.countries`) one from its programs.
 *
 * - A worldwide brand (`is_global`) gets the empty list (worldwide).
 * - So does a brand with a program sold in every market: an `is_global`
 *   program, or one with an INTERNATIONAL or GLOBAL token. Every country
 *   read lists such a brand today (#728, #2186: `countryIsoInTokens`,
 *   `globalOrCountryIsoClause`), so the list keeps it in every market.
 * - Any other brand gets its default country first, then its programs'
 *   countries in code order. Only codes the country registry holds are kept;
 *   unknown codes (a default country too) are dropped and counted.
 * - A brand with no country to give is skipped: the empty list would make it
 *   worldwide.
 *
 * Only brands with no list are read and written, each with a guarded
 * `updateOne` (`countries: { $exists: false }`), so a list an admin set is
 * never overwritten and a re-run writes nothing new. Each write records one
 * Platform activity event (`brand.countries.updated`, a system actor) in the
 * same transaction, so a brand an admin set in between leaves no event. Run
 * through `scripts/backfill-brand-countries.ts`; dry run by default.
 *
 * No dual write during expand: Create brand and `PATCH /brand/:id`
 * (`is_global`, `default_country`) leave `countries` alone, and
 * `PUT /brand/:id/countries` leaves `is_global` alone. A list written here
 * can drift from the brand afterwards, and a re-run cannot repair it (it only
 * fills absent lists). So the switch-readers step must first reconcile every
 * brand, with an overwrite mode and a diff report, not only fill absent
 * lists (#4365, review round 3).
 */
import { SEEDED_COUNTRY_CODES } from '@gogocash/contracts';
import type { Types } from 'mongoose';

import {
  HQ_ACCESS,
  activityGeoMetadata,
  tokensFromOffer,
} from 'src/admin/scope/admin-geo-scope';
import { toIso2Server } from 'src/utils/country';

import { brandCountriesSummary } from './brand-countries';

/**
 * The country registry the backfill keeps codes from, read as
 * `CountriesService.list` reads it: the collection's codes, in upper case,
 * or the seeded countries until it has rows. A row without a two-letter code
 * adds none, so no brand is given an empty code (review round 5, L4).
 */
export function countryRegistryFromRows(
  rows: ReadonlyArray<{ iso2?: unknown }>,
): ReadonlySet<string> {
  if (rows.length === 0) return new Set(SEEDED_COUNTRY_CODES);
  const codes = new Set<string>();
  for (const row of rows) {
    const code = String(row.iso2 ?? '')
      .trim()
      .toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) codes.add(code);
  }
  return codes;
}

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
  is_global?: unknown;
  countries_iso?: readonly string[] | null;
  countries?: string | null;
};

/** The availability markers that put a program in every market (#728). */
const EVERY_MARKET_TOKENS: ReadonlySet<string> = new Set([
  'INTERNATIONAL',
  'GLOBAL',
]);

/** A program sold in every market: `is_global`, or a worldwide token. */
function programSoldEverywhere(program: BackfillProgram): boolean {
  if (program.is_global === true) return true;
  return tokensFromOffer(program).some((token) =>
    EVERY_MARKET_TOKENS.has(toIso2Server(token)),
  );
}

/**
 * The list a brand gets, or `countries: null` when it has none to give.
 * `dropped` names the codes left out (program tokens and the default
 * country), for the report.
 */
export function brandCountriesFromPrograms(
  brand: BackfillBrand,
  programs: readonly BackfillProgram[],
  registry: ReadonlySet<string>,
): { countries: string[] | null; dropped: string[] } {
  if (brand.is_global === true || programs.some(programSoldEverywhere)) {
    return { countries: [], dropped: [] };
  }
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
  // A default country the registry does not hold is left out and counted,
  // like an unknown program code, so the dry run shows it (review round 4).
  if (first && !registry.has(first)) dropped.add(first);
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
      options: { session: unknown },
    ): Promise<{ modifiedCount?: number }>;
  };
  offerModel: {
    find(
      filter: Record<string, unknown>,
    ): Omit<Query<BackfillProgram[]>, 'sort' | 'limit'>;
  };
  /** `admin_activity_events`, written in the brand's transaction. */
  activity: {
    insertOne(
      doc: Record<string, unknown>,
      options: { session: unknown },
    ): Promise<unknown>;
  };
  /** Runs `work` in one transaction; a throw rolls it back. */
  runInTransaction(work: (session: unknown) => Promise<void>): Promise<void>;
  /** ISO-2 codes from the country registry. */
  registry: ReadonlySet<string>;
  /** This run: its id (in each event) and time. */
  run: { id: string; at: Date };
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
  /** Of those, not `is_global` but with a program sold in every market. */
  worldwide_from_programs: number;
  /** No country to give: left without a list. */
  skipped_no_country: number;
  /** Set by someone else between the read and the write: left alone. */
  raced: number;
  /** Codes left out (program tokens, default countries), with how many brands had each. */
  dropped: Record<string, number>;
  /** The first 20 lists found. */
  samples: Array<{ brand_id: string; brand_name: string; countries: string[] }>;
};

const NO_LIST = { countries: mongoose.trusted({ $exists: false }) };

const BRAND_COUNTRIES_BACKFILL_ACTOR = {
  id: 'script:backfill-brand-countries',
  label: 'Brand countries backfill (#4365)',
} as const;

/** The Platform activity event for one brand the backfill gives a list. */
function brandCountriesBackfillEvent(input: {
  brandId: string;
  brandName: string;
  countries: readonly string[];
  run: { id: string; at: Date };
}): Record<string, unknown> {
  return {
    occurred_at: input.run.at,
    actor_type: 'system',
    actor_id: BRAND_COUNTRIES_BACKFILL_ACTOR.id,
    actor_label: BRAND_COUNTRIES_BACKFILL_ACTOR.label,
    action: 'brand.countries.updated',
    entity_type: 'brand',
    entity_id: input.brandId,
    summary: brandCountriesSummary(input.countries, null),
    metadata: {
      ...activityGeoMetadata([...input.countries], HQ_ACCESS),
      brand_name: input.brandName,
      countries_before: null,
      countries: [...input.countries],
      worldwide: input.countries.length === 0,
      run_id: input.run.id,
      script: 'backfill-brand-countries',
    },
  };
}

/** The guarded write missed: someone set the list since the read. */
class BrandCountriesSetSinceRead extends Error {}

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
    worldwide_from_programs: 0,
    skipped_no_country: 0,
    raced: 0,
    dropped: {},
    samples: [],
  };
  let after: unknown;
  for (;;) {
    const brands = await deps.brandModel
      .find(
        after === undefined
          ? NO_LIST
          : { ...NO_LIST, _id: mongoose.trusted({ $gt: after }) },
      )
      .sort({ _id: 1 })
      .limit(pageSize)
      .select('_id brand_name is_global default_country')
      .lean()
      .exec();
    if (brands.length === 0) break;
    after = brands[brands.length - 1]._id;
    const programs = await deps.offerModel
      .find({
        brand_id: mongoose.trusted({ $in: brands.map((brand) => brand._id) }),
      })
      .select('brand_id is_global countries_iso countries')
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
      if (countries.length === 0) {
        report.worldwide += 1;
        if (brand.is_global !== true) report.worldwide_from_programs += 1;
      }
      const brandName =
        typeof brand.brand_name === 'string' ? brand.brand_name : '';
      if (report.samples.length < 20) {
        report.samples.push({
          brand_id: String(brand._id),
          brand_name: brandName,
          countries,
        });
      }
      if (!options.apply) continue;
      try {
        await deps.runInTransaction(async (session) => {
          // The event first, in the same transaction: a write never lands
          // unrecorded, and a raced brand rolls its event back.
          await deps.activity.insertOne(
            brandCountriesBackfillEvent({
              brandId: String(brand._id),
              brandName,
              countries,
              run: deps.run,
            }),
            { session },
          );
          const result = await deps.brandModel.updateOne(
            { _id: brand._id as Types.ObjectId, ...NO_LIST },
            { $set: { countries } },
            { session },
          );
          if ((result.modifiedCount ?? 0) !== 1) {
            throw new BrandCountriesSetSinceRead();
          }
        });
        report.written += 1;
      } catch (error) {
        if (!(error instanceof BrandCountriesSetSinceRead)) throw error;
        report.raced += 1;
      }
    }
    if (brands.length < pageSize) break;
  }
  return report;
}
