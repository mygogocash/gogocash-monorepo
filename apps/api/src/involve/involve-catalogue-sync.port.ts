/**
 * InvolveCatalogueSyncPort: the data-access port of the Involve catalogue
 * sync (#6465 Part 9). It holds the store calls of the single-offer import
 * (`importOfferFromFeed` and `findImportedInvolveOffer`), the commercial
 * write of the catalogue sync (`persistInvolveCommercialData`, with the
 * identity relink it hands `relinkMissingInvolveTrackingIdentities` and the
 * Fee Structure read of the Manual fee flag) and the read of the tracking-hop
 * sweep (`hidePausedInvolveTrackingHops`). `MongoInvolveCatalogueSyncAdapter`
 * is the MongoDB side, and every adapter runs
 * `involve-catalogue-sync.port.contract.ts`.
 *
 * `InvolveService` sends these calls through the port since Part 10, with the
 * three integrity transactions (`findAll`, `importOfferFromFeed` and
 * `syncRecentlyUpdatedOffers`) on `withIntegrityMutationWithTx`.
 *
 * Each method is one call the service sends today, call for call: the same
 * filter in the same key order, the same update and the same options. The
 * programmes belong to the `offer` module and the Fee Structure to
 * `withdraw`; this module reads and writes them here, in its own adapter
 * (#6402 question 2, option A). Which programme a sync writes, what it writes
 * and every refusal are decided in the service, not here. The Involve HTTP
 * calls stay in the service and never run inside a store transaction.
 *
 * Rows are plain objects (no document methods), each value as the store keeps
 * it: an id stays the store's id (an ObjectId on MongoDB) and a date a date.
 * The service hands these rows to the cap-currency guard, the commercial
 * history and the relink, which compare and write by the id as read, so the
 * rows keep the types they have today. A write that targets a row it read
 * takes that row's `_id` as read.
 *
 * Transactions: a write that runs inside a sync's run and outside it takes
 * `tx: TransactionToken | null` (`null` is the write outside one, the legacy
 * path of `withNormalWrite`). A read that may take part in a run takes `tx?`.
 * The two catalogue lists take no token: the service reads them outside the
 * session today, inside a run as well. A write with a token commits or aborts
 * with the run, and a duplicate key it meets ends the run with
 * `DuplicateKeyError` (#6557).
 *
 * Failures: a store failure rejects with the store's own error; no method
 * answers null, an empty list, `'exists'` or a row for a database that is
 * down. The one exception is `manualFeePercent`, which fails closed as it
 * does today and logs that; no other method logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

/** A stored programme: plain, the fields the read names, each value as the store keeps it. Its `_id` is always read. */
export type CatalogueProgrammeRow = { readonly _id: unknown } & Readonly<
  Record<string, unknown>
>;

/**
 * A programme read with a `select` the caller chose. The store answers `_id`
 * unless the select excludes it (`-_id`), so a row may have none; a row
 * without `_id` is never a write target (`writeClaimedProgramme` with no
 * `rowId` writes the store's first match, not the row that was read).
 */
export type ProjectedProgrammeRow = Readonly<Record<string, unknown>>;

/**
 * What `insertImportedOffer` did. `'exists'`: a programme of this offer id
 * was already stored, and its import fields did not change (the call is an
 * upsert, so the schema's timestamps still stamp `updatedAt`, as the same
 * call does today). `{ outcome: 'duplicate' }`: outside a run, a unique key
 * refused the insert (a rival import won the race); nothing of this call was
 * stored. Its `cause` is the store's own error, the very object the store
 * threw: a caller that finds no winning row lets it leave, as main's import
 * does (#6465 Part 10). The caller never reads a store code from it.
 */
export type ImportedOfferInsert =
  | 'inserted'
  | 'exists'
  | { readonly outcome: 'duplicate'; readonly cause: unknown };

/** The managed sync update the service builds (`buildManagedAffiliateSyncUpdate`, with the intake answer). */
export type CatalogueSyncUpdate = {
  readonly $set?: Readonly<Record<string, unknown>>;
  readonly $setOnInsert?: Readonly<Record<string, unknown>>;
};

export abstract class InvolveCatalogueSyncPort {
  /**
   * The Involve programme (`source` involve or none) whose `offer_id` or
   * `provider_offer_id` is `offerId`, as `_id`, `offer_id`, `status`,
   * `offer_name_display`, `offer_name` and `partner_display_name`;
   * null when none. A programme of another network with the same id is not
   * this one. When two match, the store's first. Never in a run.
   */
  abstract findImportedOffer(
    offerId: number,
  ): Promise<CatalogueProgrammeRow | null>;

  /**
   * Insert the Involve programme of this `offer_id` with `fields`, only when
   * no Involve programme of that `offer_id` is stored: a stored one keeps its
   * fields and answers `'exists'` (the upsert still moves its `updatedAt`).
   * The stored row carries `offer_id` and
   * `fields`. Outside a run (`null`), a unique key that refuses the insert
   * answers `{ outcome: 'duplicate', cause }` with the store's own error;
   * inside a run it rejects with `DuplicateKeyError` and ends the run.
   */
  abstract insertImportedOffer(
    offerId: number,
    fields: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<ImportedOfferInsert>;

  /**
   * Every Involve programme that is not disabled and is neither
   * `pending_review` nor `rejected`, as `_id`, `offer_id`,
   * `merchant_id`, `offer_name`, `preview_url`, `tracking_link`,
   * `provider_offer_id`, `provider_merchant_id` and `partner_availability`.
   * No order is promised. Never in a run (the sync reads it outside the
   * session today).
   */
  abstract listSyncCatalogue(): Promise<CatalogueProgrammeRow[]>;

  /**
   * Fee Structure's system percent for the Manual fee flag while
   * `PROGRAM_MANUAL_FEE_ENABLED=1`, read once per run; undefined while the
   * switch is off, and when the read fails (it logs that). Never throws.
   */
  abstract manualFeePercent(): Promise<number | undefined>;

  /**
   * The relink's write (`relinkMissingInvolveTrackingIdentities`): `$set`
   * `set` on the programme with this `_id`, as read. Any programme, of any
   * network; no other row changes.
   */
  abstract relinkTrackingIdentity(
    rowId: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * The Involve programme whose `offer_id` or `provider_offer_id` is
   * `offerId` (a programme the relink claimed), as the fields `select` names
   * and `_id` unless `select` excludes it; null when none. With a token it
   * reads inside that run.
   */
  abstract readClaimedProgramme(
    offerId: number,
    select: string,
    tx?: TransactionToken,
  ): Promise<ProjectedProgrammeRow | null>;

  /**
   * `$set` `set` on the claimed programme: the Involve programme whose
   * `offer_id` or `provider_offer_id` is `offerId`, and whose `_id` is
   * `rowId` when `rowId` is given (the row `readClaimedProgramme` read).
   * With `rowId` null or undefined, the store's first match. Never inserts.
   */
  abstract writeClaimedProgramme(
    offerId: number,
    rowId: unknown,
    set: Readonly<Record<string, unknown>>,
    tx: TransactionToken | null,
  ): Promise<void>;

  /**
   * The Involve programme whose `offer_id` is `offerId` (a
   * `provider_offer_id` is not read), as the fields `select` names and `_id`
   * unless `select` excludes it; null when none. With a token it reads inside
   * that run.
   */
  abstract readRefreshProgramme(
    offerId: number,
    select: string,
    tx?: TransactionToken,
  ): Promise<ProjectedProgrammeRow | null>;

  /**
   * Write `update` on the Involve programme whose `offer_id` is `offerId`,
   * and insert it only when `insert` is true and none is stored (the
   * inserted row carries `offer_id`, the `$set` and the `$setOnInsert`
   * fields). `insertedId` is the new row's id as text, and null when no row
   * was inserted. Outside a run a duplicate key rejects with the store's own
   * error; inside a run it rejects with `DuplicateKeyError`.
   */
  abstract refreshProgramme(
    offerId: number,
    update: CatalogueSyncUpdate,
    insert: boolean,
    tx: TransactionToken | null,
  ): Promise<{ insertedId: string | null }>;

  /**
   * Every live Involve programme (`ACTIVE_OFFER_FILTER`) whose
   * `tracking_link` is text, as `_id`, `offer_id`, `offer_name`,
   * `offer_name_display` and `tracking_link`, for the
   * tracking-hop sweep. No order is promised. Never in a run.
   */
  abstract listTrackedLiveProgrammes(): Promise<CatalogueProgrammeRow[]>;
}
