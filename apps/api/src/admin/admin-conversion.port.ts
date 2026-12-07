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
 * Part 32c adds the single-record and manual-conversion reads.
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
 * Mongoose casts it.
 *
 * Order: a page and the export are newest `datetime_conversion` first, the
 * only sort key. Rows that share a `datetime_conversion` come back in an
 * order the store chooses, which no method promises.
 *
 * Rows are plain objects (no document methods), each value as stored: an id
 * stays the store's id (an ObjectId on MongoDB) and a date a date. A field
 * the row lacks is absent, never null or a default.
 *
 * Failures: a store failure rejects with the store's own error, unchanged;
 * no method answers zero, null or an empty list for a database that is down.
 * No method throws at once, and none logs. No method writes.
 */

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
}
