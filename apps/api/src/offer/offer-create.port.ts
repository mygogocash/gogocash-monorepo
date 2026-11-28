/**
 * The admin offer create (#6463 Part 16): `POST /offer`
 * (`OfferService.createAdminOffer`), its legacy create before the category
 * integrity latch exists, and its fenced create after it (`persist`), which
 * runs in a `withIntegrityMutationWithTx` run when the request has no upload
 * and no request key, and in the durable media write's commit run
 * (`PolicyMediaWriteService.executeWithTx`) otherwise, with the owner read
 * that write sends on a replay and when it resolves a failure
 * (`readCommittedOwner`). `MongoOfferCreateAdapter` is the MongoDB side. Every
 * adapter runs `offer-create.port.contract.ts`.
 *
 * A new programme is a money record (its member rate, cap and tracking link),
 * and the fenced create writes it together with the integrity epoch, the
 * category touch and each media registry touch, or not at all. So the create
 * takes the run's token in the fenced branch and `null` in the legacy one.
 * `OfferService` keeps every decision: the admin's country scope, the checks,
 * the fields a new programme gets, the uploads and their order, and the
 * answers. The port only writes and reads rows.
 *
 * Rows are plain objects (no document methods), with each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. A store failure throws: nothing answers null for a database that is
 * down. Nothing here logs.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * A new offer's fields, in the order they are sent. The fenced create names
 * the offer's `_id` (the store's id); the legacy create leaves it to the store.
 */
export type NewOfferFields = Readonly<Record<string, unknown>>;

/** An offer as stored: plain, every stored field, each value as stored. */
export type StoredOfferRow = Readonly<Record<string, unknown>>;

export abstract class OfferCreatePort {
  /**
   * Stores one new offer with `fields`, and answers it as stored: the fields
   * in the order they were given, what the offer schema fills in (its
   * defaults and `__v`), the time it was written (`createdAt`, `updatedAt`),
   * and the id the store gave it when `fields` names none. A field the schema
   * does not declare is not stored. In the run when a token is given, outside
   * any run when null.
   *
   * A unique key that refuses the offer (its `_id`, or `source` and
   * `offer_id`): outside a run, the store's own error, as before the move (the
   * legacy create never had a named answer); in the run, `DuplicateKeyError`,
   * which ends the run (#6557).
   */
  abstract create(
    fields: NewOfferFields,
    tx: TransactionToken | null,
  ): Promise<StoredOfferRow>;

  /**
   * The offer with this id (24 hex characters), every stored field as stored,
   * with what the offer schema declares for a field it does not store (the
   * read before the move was hydrated, which fills those in), read outside
   * any run from the store's primary: the authoritative answer the durable
   * media write needs on a replay and when it resolves a failure
   * (`PolicyMediaWriteInput.readCommittedOwner`). It sees what runs
   * committed, never what a run still holds. Null when no offer has the id.
   */
  abstract committedOffer(offerId: string): Promise<StoredOfferRow | null>;
}
