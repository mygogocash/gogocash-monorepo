import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { Brand } from './schemas/brand.schema';

/**
 * The brand service's read port (Neon move, #6464 Part 4). The guards and
 * helpers of `BrandService` (the Fee Structure percent, the country-team
 * scope checks and the slug checks) reach brands, programs and the Fee
 * Structure only through it; `MongoBrandReadAdapter` is the MongoDB side,
 * and every adapter runs `brand-read.port.contract.ts`. Later Parts of #6464
 * add the brand service's other reads here. `CatalogService` reads its shop
 * and brand lists, its shop slug check, its brand check before a product
 * write and its country-team brand scope here too (#6464 Part K4).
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

/**
 * A whole brand row as stored, for the catalog's shop and brand lists: the
 * fields the stored row has, unchecked, with the ones the schema's timestamps
 * add.
 */
export type CatalogBrandRow = Brand & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** The public shop list's question, already validated by the catalog. */
export type PublishedShopsQuery = {
  /**
   * Only brands whose `brand_name` contains this text, trimmed, compared
   * without case and read as literal text (no pattern); every brand when
   * absent.
   */
  search?: string;
  /** At most this many rows. */
  limit: number;
};

/** The admin shop and brand lists' question, already scoped by the catalog. */
export type CatalogBrandsQuery = {
  /** As in `PublishedShopsQuery.search`. */
  search?: string;
  /** Only brands with a shop: a `shop_slug` that is a non-empty string. */
  shopsOnly: boolean;
  /**
   * A country team's scope: only worldwide brands (`is_global: true`) and
   * the brands with these ids. Every brand when absent; an empty list leaves
   * the worldwide brands only.
   */
  scopeBrandIds?: readonly Types.ObjectId[];
  /** At most this many rows. */
  limit: number;
};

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

  /**
   * The published, visible shops (#6464 Part K4): brands stored with
   * `disabled: false`, `shop_visible: true` and `shop_status: 'published'`,
   * each exactly (a row that lacks one of the three is left out). By
   * `brand_name`, A to Z; at most `limit` rows, each the whole row as stored.
   */
  abstract listPublishedShops(
    query: PublishedShopsQuery,
  ): Promise<CatalogBrandRow[]>;

  /**
   * The admin shop and brand lists (#6464 Part K4): brands stored with
   * `disabled: false` (exactly; a row without the field is left out). The
   * most recently updated first, then by `brand_name`, A to Z; at most
   * `limit` rows, each the whole row as stored.
   */
  abstract listCatalogBrands(
    query: CatalogBrandsQuery,
  ): Promise<CatalogBrandRow[]>;

  /**
   * Whether a brand other than `exceptBrandId`, disabled or not, holds this
   * shop slug (#6464 Part K4, the catalog's shop slug check). The catalog
   * normalizes the slug first. This is the catalog's own query, which its
   * recordings pin; `isShopSlugTaken` is the brand service's.
   */
  abstract hasShopSlugHolder(
    slug: string,
    exceptBrandId?: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * Whether the brand with this id is stored with `disabled: false`
   * (exactly: a brand without the field, or disabled, is not). With `tx` the
   * read joins that transaction and sees its own uncommitted writes
   * (#6464 Part K4, the catalog's check before a product write).
   */
  abstract isEnabledBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<boolean>;

  /**
   * The ids of the brands with a program (an offer, disabled or not) that is
   * worldwide (`is_global: true`) or lists one of these countries, or
   * `INTERNATIONAL` or `GLOBAL`, in `countries_iso` (#6464 Part K4, a
   * country team's catalog scope). Each id once, in no set order; a program
   * without a `brand_id` adds none. An empty list of countries matches no
   * program.
   */
  abstract listBrandIdsWithProgramsIn(
    countries: readonly string[],
  ): Promise<Types.ObjectId[]>;
}
