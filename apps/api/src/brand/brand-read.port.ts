import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The brand service's read port (Neon move, #6464 Part 4). The guards and
 * helpers of `BrandService` (the Fee Structure percent, the country-team
 * scope checks and the slug checks) reach brands, programs and the Fee
 * Structure only through it; `MongoBrandReadAdapter` is the MongoDB side,
 * and every adapter runs `brand-read.port.contract.ts`. Later Parts of #6464
 * add the brand service's other reads here.
 *
 * Rows are plain and as stored, unchecked: a field the stored row lacks is
 * absent. Guard reads keep `ObjectId` ids and the Offer reads return text ids.
 * A store failure throws; it is never an
 * empty, missing or "free" answer.
 */

/** The Fee Structure row, as the fee fallbacks read it. */
export type FeeStructureSystemRow = {
  _id: Types.ObjectId;
  /** The platform's percent, as stored; absent when the row has none. */
  system?: number | null;
};

/**
 * A brand as the country-team scope checks read it: the whole stored row.
 * The checks use only these fields.
 */
export type BrandScopeRow = {
  _id: Types.ObjectId;
  is_global?: boolean;
  default_country?: string;
};

/** A program's country fields, as the scope checks read them. */
export type ProgramCountriesRow = {
  _id: Types.ObjectId;
  countries_iso?: string[] | null;
  countries?: string | null;
};

export type EnabledBrandNameRow = { id: string; brand_name: unknown };
export type PublicBrandRow = Record<string, unknown>;

export abstract class BrandReadPort {
  /** Enabled linked brands, with string ids and names as stored, in store order. */
  abstract findEnabledBrandNames(
    ids: readonly string[],
  ): Promise<readonly EnabledBrandNameRow[]>;

  /** Enabled linked brands with their names, main links and program orders. */
  abstract findMarketDedupeBrands(
    ids: readonly string[],
  ): Promise<PublicBrandRow[]>;

  /** Enabled linked brands with presentation fields. An empty list reads nothing. */
  abstract findHomeFeedBrands(
    ids: readonly string[],
  ): Promise<PublicBrandRow[]>;

  /** Enabled linked brands with the fields used by public CMS cards. */
  abstract findCardBrands(ids: readonly string[]): Promise<PublicBrandRow[]>;

  /**
   * The Fee Structure row's `system` percent, or null when no row is stored.
   * When more than one row is stored, the first in the store's own order
   * (MongoDB: natural order); the Fee Structure keeps one row.
   */
  abstract findFeeStructureSystem(): Promise<FeeStructureSystemRow | null>;

  /** The brand with this id, disabled or not, or null when there is none. */
  abstract findBrandForScopeCheck(
    brandId: Types.ObjectId,
  ): Promise<BrandScopeRow | null>;

  /**
   * The country fields of every program of the brand, disabled or not, in
   * no set order.
   */
  abstract listProgramCountries(
    brandId: Types.ObjectId,
  ): Promise<ProgramCountriesRow[]>;

  /**
   * Whether a brand other than `exceptBrandId`, disabled or not, holds this
   * slug as its brand slug or as one of its former slugs. The slug asked
   * about is trimmed and lower-cased for the brand slug (as a save stores
   * one) and compared as given for the former slugs. With `tx` the read
   * joins that transaction and sees its own uncommitted writes.
   */
  abstract isBrandSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean>;

  /**
   * Whether a brand other than `exceptBrandId`, disabled or not, holds this
   * shop slug. The slug asked about is trimmed and lower-cased first, as a
   * save stores a shop slug. With `tx` the read joins that transaction and
   * sees its own uncommitted writes.
   */
  abstract isShopSlugTaken(
    slug: string,
    exceptBrandId?: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean>;
}
