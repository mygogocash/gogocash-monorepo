/**
 * AdminConversionPort: the conversion reads of the root file
 * `admin/admin.service.ts` (#6405 Part 32b). This first slice holds the
 * reads of the conversion list, its summary and its export, the conversions
 * a withdrawal names, the admin-created conversion list, and the market read
 * before an Involve re-read:
 * - `getConversionAll`: the page (`conversionPage`) and its total
 *   (`countConversions`);
 * - `conversionListSummary`: each frame's total (`countConversionsInFrame`);
 * - `exportConversionList`: the total (`countConversions`) and the rows
 *   (`conversionExportRows`);
 * - `getConversionInWithdraw`: `findConversionsByIds`;
 * - `getCreatedConversions`: `createdConversionPage` and
 *   `countCreatedConversions`;
 * - `updateConversionDataByConversionId`: `storedInvolveMarket`.
 *
 * Part 32c adds the single-record and manual-conversion reads, on the
 * Conversion, User and Offer models:
 * - `releaseQuarantinedConversion`: `findConversionByConversionId`;
 * - `getConversionInvolveAll`: `findInvolveConversionMember`, once per row;
 * - `addManualConversion`: `findMemberForManualConversion`, then
 *   `findInvolveOffer` and, when it answers null, `findLegacyOffer`, then
 *   `findConversionByMerchantOrder`.
 *
 * `MongoAdminConversionAdapter` is the MongoDB side; every adapter runs
 * `admin-conversion.port.contract.ts`. `AdminService` keeps sending its own
 * calls until Part 33a moves it onto this port.
 *
 * Each method is one call the service sends today, call for call. The
 * service builds every filter (search, status, market and the admin's
 * country scope), decides who may read, refuses a missing fee record, and
 * labels the rows after the read; none of that is done or changed here.
 *
 * Filters: an aggregate's `$match` and a `find`'s filter go to the store as
 * given. An aggregate casts nothing (a Conversion ID given as text never
 * matches a stored number); a `find`, a `findOne` and a count of
 * `countCreatedConversions` cast the filter to the conversion schema, as
 * Mongoose casts it. The member and offer reads cast theirs to the member
 * and offer schemas.
 *
 * Order: a page and the export are newest `datetime_conversion` first, the
 * only sort key. Rows that share a `datetime_conversion` come back in an
 * order the store chooses, which no method promises.
 *
 * Rows are plain objects (no document methods), each value as stored: an id
 * stays the store's id (an ObjectId on MongoDB) and a date a date. A field
 * the row lacks is absent, never null or a default. The one exception is
 * `findInvolveConversionMember`, whose three fields are read through the
 * member schema, as main's hydrated read gives them.
 *
 * Failures: a store failure rejects with the store's own error, unchanged;
 * no method answers zero, null or an empty list for a database that is down.
 * No method throws at once, and none logs. No method writes.
 */

import type { Types } from 'mongoose';

/** A filter the service built, sent to the store as it is. */
export type ConversionFilter = Readonly<Record<string, unknown>>;

/** The two fee record fields the list's member cashback reads. */
export type ConversionListFee = {
  /** `FeeRate.system`, the fee percentage GoGoCash keeps. */
  readonly system: number;
  /** `FeeRate.max_cap`, the global safety limit. */
  readonly max_cap: number;
};

/** Which rows of the sorted set a page holds: `skip` rows passed, at most `limit` kept. */
export type ConversionPaging = {
  readonly skip: number;
  readonly limit: number;
};

/** A stored conversion, or the fields a read keeps of it; a field the row lacks is absent. */
export type ConversionRow = Readonly<Record<string, unknown>>;

/**
 * One conversion as the export reads it: the fields of
 * `CONVERSION_EXPORT_PROJECTION` the row has, `payoutNew` worked out, and no
 * `_id`.
 */
export type ConversionExportRow = Readonly<Record<string, unknown>>;

/** The stored market of an Involve conversion: `market` only, absent when the row has none. */
export type StoredConversionMarket = { readonly market?: unknown };

/**
 * The member the Involve conversion list shows beside a row: the three
 * fields `getConversionInvolveAll` reads from the hydrated member, each as
 * the member schema reads it back (a username or email stored as a number
 * reads as text). `username` or `email` is absent when the member has none.
 */
export type InvolveConversionMember = {
  readonly _id: unknown;
  readonly username?: unknown;
  readonly email?: unknown;
};

/** A stored member, lean: every stored field as stored, no schema default added. */
export type StoredMemberRow = Readonly<Record<string, unknown>>;

/**
 * A catalogue offer cut to `offer_name merchant_id currency`: `_id` and each
 * of those fields the row stores, as stored; a field it lacks is absent.
 */
export type ManualConversionOffer = {
  readonly _id: unknown;
  readonly offer_name?: unknown;
  readonly merchant_id?: unknown;
  readonly currency?: unknown;
};

/**
 * A stored conversion cut to `_id conversion_id conversion_status`, as
 * stored; a field the row lacks is absent.
 */
export type MerchantOrderConversion = {
  readonly _id: unknown;
  readonly conversion_id?: unknown;
  readonly conversion_status?: unknown;
};

export abstract class AdminConversionPort {
  /**
   * One page of the conversion list (`getConversionAll`): the rows that
   * match `filter`, newest `datetime_conversion` first, `paging.skip`
   * passed and at most `paging.limit` kept. Each row is then joined to its
   * offer (the conversion's catalogue offer id and source, a row with no
   * source read as Involve; the first match only), and given the wallet's
   * `max_cap`, `catalog_policy_resolved` and member cashback (`payoutNew`)
   * from `fee` and the cap dates and cashback lock the environment sets.
   *
   * Each row keeps `_id` and the list's columns it has, plus
   * `original_conversion_status` and `release_refused_reason` from `raw`,
   * the take-back marker, and, only when `paidOnlyFrom` is set, the facts
   * the paid-only label reads. The service deletes both of those after its
   * labels. A conversion with no matching offer is kept, unjoined.
   */
  abstract conversionPage(
    filter: ConversionFilter,
    paging: ConversionPaging,
    fee: ConversionListFee,
    paidOnlyFrom: Date | null,
  ): Promise<ConversionRow[]>;

  /**
   * How many conversions match `filter`, counted by the aggregate's own
   * uncast `$match` (`getConversionAll` and `exportConversionList`). Zero
   * when none matches.
   */
  abstract countConversions(filter: ConversionFilter): Promise<number>;

  /**
   * `countConversions`, with the read bounded at `maxTimeMs` of server time
   * (`conversionListSummary`, one frame). A read that passes it rejects
   * with the store's time-limit error, never a zero.
   */
  abstract countConversionsInFrame(
    filter: ConversionFilter,
    maxTimeMs: number,
  ): Promise<number>;

  /**
   * The export's rows (`exportConversionList`): the conversions that match
   * `filter`, newest `datetime_conversion` first, at most `limit` (the
   * service asks for one past its cap, to see a set too large). Joined and
   * priced as `conversionPage` does, then cut to the export's fields.
   */
  abstract conversionExportRows(
    filter: ConversionFilter,
    limit: number,
    fee: ConversionListFee,
  ): Promise<ConversionExportRow[]>;

  /**
   * Every conversion that matches `filter`, the service's conversion ids
   * and country scope (`getConversionInWithdraw`), newest
   * `datetime_conversion` first, each row whole as stored. An empty list
   * when none matches.
   */
  abstract findConversionsByIds(
    filter: ConversionFilter,
  ): Promise<ConversionRow[]>;

  /**
   * One page of the admin-created conversions (`getCreatedConversions`):
   * the rows that match `query`, without `raw` (it holds the authoring
   * admin), newest `datetime_conversion` first, `paging.skip` passed and at
   * most `paging.limit` kept.
   */
  abstract createdConversionPage(
    query: ConversionFilter,
    paging: ConversionPaging,
  ): Promise<ConversionRow[]>;

  /** How many conversions match `query`, the filter cast to the schema (`getCreatedConversions`). */
  abstract countCreatedConversions(query: ConversionFilter): Promise<number>;

  /**
   * The stored market of an Involve conversion (`source` 'involve', null or
   * absent) whose `conversion_id` is `numericId`, the first the store finds
   * (`storedInvolveMarket`): `{ market }`, or `{}` when that row has no
   * market. Null when no such row is stored.
   */
  abstract storedInvolveMarket(
    numericId: number,
  ): Promise<StoredConversionMarket | null>;

  /**
   * The conversion a quarantine release names (`releaseQuarantinedConversion`):
   * the first the store finds whose `conversion_id` is `conversionId`, the
   * text cast to the schema's number (so `'640532001'` finds the stored
   * number), whole as stored. Null when none matches. Text that is not a
   * number rejects with Mongoose's CastError for `conversion_id`, before
   * any read, as main's own call does.
   */
  abstract findConversionByConversionId(
    conversionId: string,
  ): Promise<ConversionRow | null>;

  /**
   * The member whose `_id` is `memberId` (`getConversionInvolveAll`, the
   * id the service makes from a row's `aff_sub1`), read hydrated as main
   * reads it and cut to `_id`, `username` and `email`. Null when no member
   * has the id.
   */
  abstract findInvolveConversionMember(
    memberId: Types.ObjectId,
  ): Promise<InvolveConversionMember | null>;

  /**
   * The member a manual conversion credits (`addManualConversion`): the
   * member whose `_id` is `memberId`, the id as the request gave it, cast
   * to an ObjectId as `findById` casts it. Read lean: every stored field,
   * no schema default added. Null when no member has the id. An id that is
   * no ObjectId rejects with Mongoose's CastError for `_id`, before any
   * read.
   */
  abstract findMemberForManualConversion(
    memberId: string,
  ): Promise<StoredMemberRow | null>;

  /**
   * The Involve offer with catalogue id `offerId` (`addManualConversion`):
   * the first stored offer whose `source` is `'involve'` and `offer_id` is
   * `offerId`. Null when none is stored; an offer with no `source`, a null
   * one or another network's is never read here.
   */
  abstract findInvolveOffer(
    offerId: number,
  ): Promise<ManualConversionOffer | null>;

  /**
   * The legacy offer with catalogue id `offerId` (`addManualConversion`,
   * asked only when `findInvolveOffer` answers null): the first stored
   * offer that has no `source` field at all and whose `offer_id` is
   * `offerId`. Null when none is stored; a `source` stored as null is a
   * source, so that offer is not read here.
   */
  abstract findLegacyOffer(
    offerId: number,
  ): Promise<ManualConversionOffer | null>;

  /**
   * The manual conversion's duplicate pre-check (`addManualConversion`):
   * the first stored conversion whose `merchant_id` is `merchantId` and
   * `adv_sub2` is `orderId`. The same order id under another merchant is
   * not a match. Null when none matches. When several match, which one
   * comes back is the store's choice; no order is promised.
   */
  abstract findConversionByMerchantOrder(
    merchantId: number,
    orderId: string,
  ): Promise<MerchantOrderConversion | null>;
}
