import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { Offer } from '../offer/schemas/offer.schema';
import type { BrandRoute } from './schemas/brand-route.schema';
import type { Brand } from './schemas/brand.schema';

/**
 * The brand service's read port (Neon move, #6464 Part 4). The guards and
 * helpers of `BrandService` (the Fee Structure percent, the country-team
 * scope checks and the slug checks) reach brands, programs and the Fee
 * Structure only through it; `MongoBrandReadAdapter` is the MongoDB side,
 * and every adapter runs `brand-read.port.contract.ts`. Later Parts of #6464
 * add the brand service's other reads here; Part 6 adds the admin brand list,
 * Part 7 the admin brand detail and the public variant resolver.
 * `CatalogService` reads its shop and brand lists, its shop slug check, its
 * brand check before a product write and its country-team brand scope here
 * too (#6464 Part K4), and the brand and programs its country-team checks
 * and activity rows read, and the shop save's slug check (#6464 Part K5).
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

/**
 * Which brands the admin list's page may hold, by id: only these, or every
 * brand but these.
 */
export type BrandListIds =
  { only: readonly Types.ObjectId[] } | { except: readonly Types.ObjectId[] };

/**
 * The admin brand list's question (#6464 Part 6), already validated and
 * scoped by the service. The page holds enabled brands only: a brand stored
 * with `disabled: false`. A brand stored without `disabled` is not listed.
 * Each field given narrows the page; an absent field does not.
 */
export type BrandListPageQuery = {
  /**
   * Only brands whose `brand_name` contains this text, trimmed, compared
   * without case and read as literal text (no pattern).
   */
  search?: string;
  /**
   * Only brands stored with `is_global` exactly this. A brand stored without
   * `is_global` matches neither `true` nor `false`.
   */
  isGlobal?: boolean;
  /** Only brands with one of these ids, or every brand but these. */
  ids?: BrandListIds;
  /**
   * Only brands whose stored `default_country` equals this, trimmed first
   * (the brand schema trims the field).
   */
  defaultCountry?: string;
  /**
   * Only brands stored with `is_global: true`, or with one of these ids. An
   * empty list leaves the global brands alone.
   */
  globalOrIds?: readonly Types.ObjectId[];
  /** How many matching brands, in page order, come before the page. */
  skip: number;
  /** At most this many brands on the page. */
  limit: number;
};

/**
 * A brand on the admin list's page: the whole stored row, as stored. A
 * field the row lacks is absent, whatever the schema's default.
 */
export type BrandListRow = Partial<Brand> & { _id: Types.ObjectId };

/** One page of the admin brand list, and how many brands match in all. */
export type BrandListPage = {
  /**
   * The page's brands, by `brand_name` ascending in the store's binary order
   * (an upper-case letter before every lower-case one); a brand stored
   * without a name comes first.
   */
  rows: BrandListRow[];
  /** Every brand the query matches, not only the page's. */
  total: number;
};

/**
 * A program (offer) as the admin brand list embeds it under its brand: the
 * id and these fields only, each as stored and absent when not stored:
 * `brand_id offer_name offer_name_display countries currency
 * commission_store disabled tracking_link logo logo_circle banner
 * extra_store`.
 */
export type BrandListVariantRow = Partial<
  Pick<
    Offer,
    | 'brand_id'
    | 'offer_name'
    | 'offer_name_display'
    | 'countries'
    | 'currency'
    | 'commission_store'
    | 'disabled'
    | 'tracking_link'
    | 'logo'
    | 'logo_circle'
    | 'banner'
    | 'extra_store'
  >
> & { _id: Types.ObjectId };

/**
 * A brand as the admin brand detail and the public resolver read it
 * (#6464 Part 7): the whole stored row, as stored. A field the row lacks is
 * absent, whatever the schema's default.
 */
export type BrandDetailRow = Partial<Brand> & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A program (offer) of a brand: the whole stored row, as stored. */
export type BrandProgramRow = Partial<Offer> & { _id: Types.ObjectId };

/** A brand's country route: the whole stored row, as stored. */
export type BrandRouteRow = Partial<BrandRoute> & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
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
   * The admin brand list (#6464 Part 6): the distinct brand ids of every
   * program, disabled or not, that is stored with a `brand_id` that is not
   * null, in no set order.
   */
  abstract listBrandIdsWithPrograms(): Promise<Types.ObjectId[]>;

  /**
   * The admin brand list: the distinct brand ids of every program, disabled
   * or not, that is open in `country`: stored with `is_global: true`, or
   * with a `countries_iso` list that holds the country's ISO-2 code or the
   * `INTERNATIONAL` or `GLOBAL` token. `country` is an ISO-2 code or a
   * country name, trimmed and compared without case (a name the country
   * table does not know is read as its own upper-cased text); a blank
   * `country` throws. A program stored without a `brand_id` gives no id. In
   * no set order.
   */
  abstract listBrandIdsWithProgramsInCountry(
    country: string,
  ): Promise<Types.ObjectId[]>;

  /**
   * The admin brand list, for a country team: the distinct brand ids of
   * every program, disabled or not, that is open in one of `countrySet`'s
   * ISO-2 codes, by the rule of `listBrandIdsWithProgramsInCountry`. An
   * empty set reads no program and answers an empty list. In no set order.
   */
  abstract listBrandIdsWithProgramsInCountrySet(
    countrySet: readonly string[],
  ): Promise<Types.ObjectId[]>;

  /** One page of the admin brand list, and the total; see `BrandListPageQuery`. */
  abstract listBrandPage(query: BrandListPageQuery): Promise<BrandListPage>;

  /**
   * The programs, disabled or not, whose `brand_id` is one of `brandIds`,
   * as `BrandListVariantRow`s, in no set order. With `country`, only the
   * programs open in it, by the rule of
   * `listBrandIdsWithProgramsInCountry`; a `country` that names no country
   * (blank) narrows nothing.
   */
  abstract listBrandListVariants(
    brandIds: readonly Types.ObjectId[],
    country?: string,
  ): Promise<BrandListVariantRow[]>;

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

  /**
   * The brand with this id, disabled or not, as the whole stored row, or
   * null when no brand has it (#6464 Part K5: the catalog's country-team
   * check before a shop or product write, and the markets of its activity
   * row). Nothing is filled in for a field the row lacks. With `tx` the read
   * joins that transaction and sees its own uncommitted writes. This is the
   * catalog's own query, which its recordings pin; `findBrandForScopeCheck`
   * is the brand service's.
   */
  abstract findCatalogBrand(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<CatalogBrandRow | null>;

  /**
   * The id, `countries_iso` and `countries` of every program (offer) of the
   * brand, disabled or not, each field as stored and absent when not stored,
   * in no set order (#6464 Part K5, the same catalog checks). With `tx` the
   * read joins that transaction and sees its own uncommitted writes.
   */
  abstract listCatalogProgramCountries(
    brandId: Types.ObjectId,
    tx?: TransactionToken,
  ): Promise<ProgramCountriesRow[]>;

  /**
   * Whether a brand other than `brandId`, disabled or not, holds this shop
   * slug (#6464 Part K5, the catalog's shop save). The catalog normalizes the
   * slug first. The brand being saved is always named; this is the shop
   * save's own query, which its recordings pin (`hasShopSlugHolder` is the
   * slug check route's).
   */
  abstract isShopSlugHeldByOtherBrand(
    slug: string,
    brandId: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * The admin brand detail (#6464 Part 7): the brand with this id, disabled
   * or not, as a whole stored row, or null when there is none.
   */
  abstract findBrandDetail(
    brandId: Types.ObjectId,
  ): Promise<BrandDetailRow | null>;

  /**
   * The admin brand detail: every program of the brand, disabled, pending or
   * not, as whole stored rows, in the store's own order (MongoDB: natural
   * order).
   */
  abstract listBrandPrograms(
    brandId: Types.ObjectId,
  ): Promise<BrandProgramRow[]>;

  /**
   * The admin brand detail: every route of the brand, enabled or not, as
   * whole stored rows, by `country` (the store's binary order), then
   * `priority`, then `createdAt`, all ascending.
   */
  abstract listBrandRoutes(brandId: Types.ObjectId): Promise<BrandRouteRow[]>;

  /**
   * The public resolver (`GET /brand/resolve/:slug`): the first brand, in
   * the store's own order, stored with `disabled: false` whose `brand_slug`
   * is `slug` trimmed and lower-cased (as a save stores one), or whose
   * `former_slugs` hold `slug` as given. A brand stored without `disabled`
   * is not found. Null when there is none.
   */
  abstract findEnabledBrandBySlug(slug: string): Promise<BrandDetailRow | null>;

  /**
   * The public resolver: the brand's live programs (the catalogue's rule,
   * `ACTIVE_OFFER_FILTER`: not stored with `disabled: true`, a `status` other
   * than `pending_review` or `rejected`, a `partner_availability` other than
   * `unavailable`, and a `cashback_allowed` other than `false`; a field not
   * stored passes), as whole stored rows, in the store's own order (MongoDB:
   * natural order).
   */
  abstract listLiveBrandPrograms(
    brandId: Types.ObjectId,
  ): Promise<BrandProgramRow[]>;

  /**
   * The public resolver, for a brand in route-priority mode: the brand's
   * routes stored with `enabled: true`, as whole stored rows, by `priority`,
   * then `createdAt`, both ascending. A route stored without `enabled` is
   * left out.
   */
  abstract listEnabledBrandRoutes(
    brandId: Types.ObjectId,
  ): Promise<BrandRouteRow[]>;

  /**
   * The public resolver, for a brand in route-priority mode: the programs
   * with one of `programIds` that belong to the brand and are live by the
   * rule of `listLiveBrandPrograms`, as whole stored rows, in no set order.
   */
  abstract listLiveBrandProgramsByIds(
    brandId: Types.ObjectId,
    programIds: readonly Types.ObjectId[],
  ): Promise<BrandProgramRow[]>;
}
