/**
 * The product-access port of the data-access layer (Neon move, S1.6, #6396
 * Part 2). `ProductAccessService` reads and writes `product_access` and
 * `product_access_grants` only through it. Reads of `User` stay on the
 * service until the user module moves (#6399). `MongoProductAccessAdapter`
 * is the MongoDB side, and every adapter runs the shared contract in
 * `product-access.port.contract.ts`.
 *
 * Writes here run outside a transaction, so none take a transaction token.
 * A second grant for the same product and member leaves the first row. A
 * second mode write replaces the mode. Inserting a product row that is
 * already there throws, and so does any other store failure. The service
 * does not read a store error code.
 */

import type {
  ProductAccessMode,
  ProductAccessProduct,
} from './can-use-product';

export type StoredProductAccess = {
  mode: unknown;
};

/** One listed member, as the grants list reads the row. */
export type StoredProductAccessGrant = {
  user_id: string;
  granted_by: string;
  createdAt?: Date;
};

export type NewestGrantsQuery = {
  product: ProductAccessProduct;
  /** When set, only grants for these members. When omitted, every grant. */
  userIds?: readonly string[];
  limit: number;
  maxTimeMS: number;
};

export type ProductAccessInsert = {
  product: ProductAccessProduct;
  mode: ProductAccessMode;
  updatedBy: string;
};

export abstract class ProductAccessPort {
  /**
   * Builds the indexes the two collections already declare. A second call
   * is success. Throws when the store refuses.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * The access row for this exact product, or null when there is none.
   * The row is `{ mode }` only. Throws when the store cannot be read.
   */
  abstract findAccess(
    product: ProductAccessProduct,
  ): Promise<StoredProductAccess | null>;

  /**
   * The member ids granted `product`, with no time limit and no order.
   * An empty list is a real answer. Throws when the store cannot be read.
   */
  abstract listGrantUserIds(product: ProductAccessProduct): Promise<string[]>;

  /**
   * The member ids granted `product`, bounded by `maxTimeMS`. An empty list
   * is a real answer. Throws when the store cannot be read or the read
   * passes `maxTimeMS`, and does not answer an empty list for that.
   */
  abstract listGrantUserIdsBounded(
    product: ProductAccessProduct,
    maxTimeMS: number,
  ): Promise<string[]>;

  /**
   * The newest grants of `product`, `createdAt` descending, at most `limit`.
   * `userIds` limits the read to those members. Bounded by `maxTimeMS`.
   * Throws when the store cannot be read or the read passes `maxTimeMS`.
   */
  abstract findNewestGrants(
    query: NewestGrantsQuery,
  ): Promise<StoredProductAccessGrant[]>;

  /**
   * Inserts the mode, or replaces `mode` and `updatedBy` when the product
   * is already stored. A second call leaves one row. Throws when the store
   * refuses the write.
   */
  abstract upsertMode(
    product: ProductAccessProduct,
    mode: ProductAccessMode,
    updatedBy: string,
  ): Promise<void>;

  /**
   * Inserts the grant when this product and member have none. A second call
   * leaves the first `grantedBy` and does not throw. Throws when the store
   * refuses the write.
   */
  abstract insertGrantIfAbsent(
    product: ProductAccessProduct,
    userId: string,
    grantedBy: string,
  ): Promise<void>;

  /**
   * Deletes the grant for this product and member. A missing grant is
   * success. Throws when the store refuses the delete.
   */
  abstract deleteGrant(
    product: ProductAccessProduct,
    userId: string,
  ): Promise<void>;

  /**
   * Deletes every grant for this member, on every product. A member with
   * none is success. Throws when the store refuses the delete.
   */
  abstract deleteGrantsForUser(userId: string): Promise<void>;

  /**
   * Inserts Compare as Off when no Compare row is stored. An existing row
   * is left as it is, including a mode that is not Off. Throws when the
   * store refuses the write.
   */
  abstract upsertCompareOff(updatedBy: string): Promise<void>;

  /**
   * Inserts one access row. A product that is already stored throws. Throws
   * when the store refuses the write.
   */
  abstract insertAccess(row: ProductAccessInsert): Promise<void>;
}
