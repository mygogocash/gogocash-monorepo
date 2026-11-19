/**
 * The brand coupon writes and the reads that decide them (#6463 Part 15):
 * `POST /offer/update-coupon` (`OfferService.updateCoupon`, a create or an
 * edit) and `DELETE /offer/coupons/:id` (`OfferService.archiveCoupon`).
 * `MongoOfferCouponWriteAdapter` is the MongoDB side. Every adapter runs
 * `offer-coupon-write.port.contract.ts`.
 *
 * A brand coupon's discount, cap and quantity are money settings (#3960), so
 * each write and its Platform activity event commit together: the service
 * calls these in one `TransactionPort.run`, and every write takes the run's
 * token. `OfferService` keeps every decision: the admin's country scope, the
 * fields a save sets, the audit diff and the answers. The port only reads and
 * writes rows.
 *
 * Rows are plain objects (no document methods), with each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. The service builds the stored audit event from these rows, and that
 * event keeps the types it stored before the move (`metadata.changes` holds an
 * ObjectId for `offer_id`). Identifiers given to the port are 24-hex strings,
 * except the offer id a country check reads, which goes to the store as it was
 * stored (see `findOfferCountries`). A store failure throws: nothing answers
 * null or false for a database that is down. Nothing here logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

/** A stored coupon: plain, every stored field, each value as stored. */
export type StoredCouponRow = Readonly<Record<string, unknown>>;

/**
 * The offer fields the country checks read: `countries_iso` and `countries`,
 * typed as the offer schema declares them.
 */
export type OfferCountriesRow = Readonly<{
  _id: unknown;
  countries_iso?: readonly string[];
  countries?: string;
}>;

/** A coupon's `_id` and the offer id it stores, in whatever shape it is stored. */
export type CouponOfferIdRow = Readonly<{ _id: unknown; offer_id?: unknown }>;

/**
 * The fields a save sets, in the order they are sent. `offer_id` is a 24-hex
 * id, stored as the store's id.
 */
export type CouponWriteFields = Readonly<
  { offer_id: string } & Record<string, unknown>
>;

/** The fields an archive sets: when, by whom, and `disabled`. */
export type CouponArchiveFields = Readonly<Record<string, unknown>>;

export abstract class OfferCouponWritePort {
  /**
   * The coupon (24-hex id) as stored, every field, read in the run: the values
   * an edit replaces. Null when no coupon has that id, archived or not.
   */
  abstract findCouponInRun(
    couponId: string,
    tx: TransactionToken,
  ): Promise<StoredCouponRow | null>;

  /**
   * The offer's `_id`, `countries_iso` and `countries`, and nothing else of
   * it; a field the offer does not store is left out. In the run when a token
   * is given, outside any run when not. Null when no offer matches.
   *
   * `offerId` goes to the store unchanged: the 24-hex id a request names, or
   * the `offer_id` a coupon stores, which on a legacy row can be anything (an
   * id, the id as text, other text, a number, null, nothing, a list, an
   * object). The port neither checks nor converts it. On MongoDB it is read as
   * `findById` reads it: text that is an id finds that offer, a list finds an
   * offer it holds, an object finds the offer its `_id` names, null or nothing
   * finds none, and a value that cannot be an id (other text, a number) throws.
   */
  abstract findOfferCountries(
    offerId: unknown,
    tx?: TransactionToken,
  ): Promise<OfferCountriesRow | null>;

  /**
   * Sets `fields` on the coupon (24-hex id) in the run, and answers the coupon
   * as stored after the write, every field. Null, with nothing written, when
   * no coupon has that id: a save never creates a coupon.
   */
  abstract updateCoupon(
    couponId: string,
    fields: CouponWriteFields,
    tx: TransactionToken,
  ): Promise<StoredCouponRow | null>;

  /**
   * Stores a new coupon with `fields` in the run, and answers it as stored:
   * the id the store gave it, the fields, what the coupon schema fills in
   * (`quantity_used`), and the time it was written.
   */
  abstract createCoupon(
    fields: CouponWriteFields,
    tx: TransactionToken,
  ): Promise<StoredCouponRow>;

  /**
   * Sets `fields` on the coupon (24-hex id) in the run only while it is live:
   * a coupon with any stored `archived_at`, even null, is archived already.
   * True when this call archived it. False, with nothing written, when the
   * coupon is archived already or no coupon has that id.
   */
  abstract archiveIfLive(
    couponId: string,
    fields: CouponArchiveFields,
    tx: TransactionToken,
  ): Promise<boolean>;

  /** Whether a coupon (24-hex id) is stored, archived or not, read in the run. */
  abstract couponExists(
    couponId: string,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * The coupon's `_id` and the `offer_id` it stores (any shape; left out when
   * it stores none), read outside any run, for a country admin's archive.
   * Null when no coupon has that id, archived or not.
   */
  abstract findCouponOfferId(
    couponId: string,
  ): Promise<CouponOfferIdRow | null>;
}
