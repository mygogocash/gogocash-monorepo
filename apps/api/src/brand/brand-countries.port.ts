import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The brand country list's port (Neon move, #6464 Part 3). The country save
 * and the shop slug check (`BrandCountriesService`) and the countries
 * backfill (`runBrandCountriesBackfill`) reach brands and programs only
 * through it; `MongoBrandCountriesAdapter` is the MongoDB side, and every
 * adapter runs `brand-countries.port.contract.ts`. Rows are plain and as
 * stored, unchecked: a field the stored row lacks is absent, and ids stay
 * `ObjectId`. A store failure throws; it is never an empty or missed answer.
 */

/** A brand as a country save reads it. */
export type BrandCountriesRow = {
  _id: Types.ObjectId;
  brand_name?: string;
  is_global?: boolean;
  default_country?: string;
  /** The stored list, any shape; absent when the brand has none. */
  countries?: unknown;
};

/** A program's market fields, as the country checks read them. */
export type ProgramMarketsRow = {
  _id: Types.ObjectId;
  countries_iso?: string[] | null;
  countries?: string | null;
  is_global?: boolean;
};

/** A brand's stored list, read again after a missed write. */
export type StoredCountriesRow = {
  _id: Types.ObjectId;
  countries?: unknown;
};

/** A brand the backfill may give a list: it has none. */
export type BackfillBrandRow = Omit<BrandCountriesRow, 'countries'>;

/** A program of a backfill page, with the brand it belongs to. */
export type BackfillProgramRow = ProgramMarketsRow & {
  brand_id?: Types.ObjectId;
};

export abstract class BrandCountriesPort {
  /**
   * The brand's name, `is_global`, default country and stored list, or null
   * when no brand has this id.
   */
  abstract findBrandForCountries(
    brandId: Types.ObjectId,
  ): Promise<BrandCountriesRow | null>;

  /** The market fields of every program of the brand, in no set order. */
  abstract listProgramMarkets(
    brandId: Types.ObjectId,
  ): Promise<ProgramMarketsRow[]>;

  /**
   * Replaces the brand's list in one conditional write. `readCountries` is
   * the row's `countries` from `findBrandForCountries`. `undefined` matches
   * only an absent field. Other values use MongoDB's direct field matching.
   * An array matches the same ordered array as the field value or an array
   * element. A legacy scalar matches an equal field value or array element.
   * `null` matches an absent field, a stored `null` or an array containing
   * `null`. If the guard misses or the brand is gone, returns `'changed'`
   * without writing or creating a row. With `tx` the write joins it. With
   * `null` it lands at once on its own.
   */
  abstract replaceCountriesIfUnchanged(
    brandId: Types.ObjectId,
    readCountries: unknown,
    countries: string[],
    tx: TransactionToken | null,
  ): Promise<'replaced' | 'changed'>;

  /** The brand's stored list (absent when it has none), or null when gone. */
  abstract findStoredCountries(
    brandId: Types.ObjectId,
  ): Promise<StoredCountriesRow | null>;

  /**
   * Whether a brand other than `exceptBrandId` holds this shop slug. The slug
   * asked about is trimmed and lower-cased first, as a save stores a shop
   * slug; the stored slug is compared as it is.
   */
  abstract isShopSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * Up to `limit` brands with no list (a stored `null` or empty list is a
   * list), in ascending id order, after `afterId` when given.
   */
  abstract pageBrandsWithoutCountries(
    afterId: Types.ObjectId | undefined,
    limit: number,
  ): Promise<BackfillBrandRow[]>;

  /** The market fields of every program of these brands, in no set order. */
  abstract listProgramMarketsOfBrands(
    brandIds: Types.ObjectId[],
  ): Promise<BackfillProgramRow[]>;

  /**
   * Gives the brand this list inside `tx`, only while it still has none.
   * `'already-set'` when it has one by now (a stored `null` included) or is
   * gone; nothing is written or created then.
   */
  abstract fillCountriesIfAbsent(
    brandId: Types.ObjectId,
    countries: string[],
    tx: TransactionToken,
  ): Promise<'filled' | 'already-set'>;
}
