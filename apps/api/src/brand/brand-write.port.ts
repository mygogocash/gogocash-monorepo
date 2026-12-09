import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { Brand } from './schemas/brand.schema';

/**
 * The brand service's write port (Neon move, #6464 Part 5): the brand create
 * (`BrandService.create`, its legacy and its fenced branch), the owner commit
 * of the durable media create (`createWithMedia`) and of the media update
 * (`updateMedia`), and the committed-owner read those two media writes send
 * on a replay and when they resolve a failure
 * (`PolicyMediaWriteInput.readCommittedOwner`). `MongoBrandWriteAdapter` is
 * the MongoDB side; every adapter runs `brand-write.port.contract.ts`.
 *
 * `CatalogService` saves a shop's fields here too (`setShopFields`, #6464
 * Part K5).
 *
 * `BrandService` keeps every decision: the admin's country scope, the slug
 * and category checks, the fields a new brand gets, the uploads, the 404 for
 * a missing brand and the answers. The port only writes and reads rows.
 *
 * Rows are plain objects (no document methods), each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. The brand service's write answers and the committed read carry what
 * the brand schema declares for a field the row does not store (before the
 * move these were hydrated documents, which fill those in); the shop save's
 * answer is the row as stored, with nothing filled in (before the move it
 * was a lean read). A store failure throws: nothing
 * answers null for a database that is down. Nothing here logs.
 *
 * A unique key that refuses a write (`_id`, `brand_slug` or `shop_slug`)
 * rejects with the store's own error, in a run as outside one: the callers'
 * session-form transactions (`CategoryIntegrityService.withIntegrityMutation`
 * and `PolicyMediaWriteService.execute`) hand the store's error on, and the
 * media command stores its text as `last_error`. A run's owner
 * (`TransactionPort.run`) ends the run when that error leaves it. The caller
 * never catches it inside the run.
 */

/** A brand as stored: plain, every stored field, each value as stored. */
export type StoredBrandRow = Brand & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** A new brand's fields, as `BrandService` sends them. */
export type NewBrandFields = Readonly<Record<string, unknown>>;

/**
 * The shop fields a shop save sets, as `CatalogService` builds them (the
 * shop slug, status and visibility, the fulfilment owner and the support and
 * policy texts).
 */
export type BrandShopFields = Readonly<Record<string, unknown>>;

/**
 * The media fields a media update sets: each replaced image's URL and its
 * stored asset (`logo` and `logo_asset`, `logo_circle` and
 * `logo_circle_asset`, `banner` and `banner_asset`).
 */
export type BrandMediaFields = Readonly<Record<string, unknown>>;

export abstract class BrandWritePort {
  /**
   * Stores one new brand with `fields` and answers it as stored: the fields
   * given, what the brand schema fills in (its defaults and `__v` 0), the
   * time it was written (`createdAt`, `updatedAt`), and the id the store gave
   * it when `fields` names none. A field the schema does not declare is not
   * stored. In the run when a token is given; outside any run when null.
   */
  abstract createBrand(
    fields: NewBrandFields,
    tx: TransactionToken | null,
  ): Promise<StoredBrandRow>;

  /**
   * Sets `fields` on the brand with this id, in the run, and answers the
   * brand as stored after the write (with its new `updatedAt`). Each value is
   * checked against the brand schema first; a value the schema refuses
   * rejects and nothing is written. Null, and nothing written, when no brand
   * has the id.
   */
  abstract setBrandMedia(
    brandId: Types.ObjectId,
    fields: BrandMediaFields,
    tx: TransactionToken,
  ): Promise<StoredBrandRow | null>;

  /**
   * Sets `fields` on the brand with this id, outside any run, and answers the
   * brand as stored after the write (with its new `updatedAt`), plain and
   * with nothing filled in for a field the row does not store (#6464 Part
   * K5, the catalog's shop save). A field the brand schema does not declare
   * is not stored. A shop slug another brand holds is refused by the store's
   * unique key: the store's own error, and nothing written. Null, and nothing
   * written, when no brand has the id.
   */
  abstract setShopFields(
    brandId: Types.ObjectId,
    fields: BrandShopFields,
  ): Promise<StoredBrandRow | null>;

  /**
   * The brand with this id, read outside any run from the store's primary:
   * the authoritative answer the durable media write needs. It sees what
   * runs committed, never what a run still holds. Null when no brand has the
   * id.
   */
  abstract committedBrand(
    brandId: Types.ObjectId,
  ): Promise<StoredBrandRow | null>;
}
