/**
 * The product-access port of the data-access layer (Neon move, S1.6, #6396
 * Part 2). `ProductAccessService` reads and writes `product_access` and
 * `product_access_grants` only through it. Since Part 10 it also holds the
 * module's reads of member accounts (`users`, which the user module owns
 * and writes), for `ProductAccessService` and `ProductAccessSummaryService`:
 * a module reads another module's records in its own adapter (#6402
 * question 2, option A). `MongoProductAccessAdapter` is the MongoDB side,
 * and every adapter runs the shared contracts in
 * `product-access.port.contract.ts`.
 *
 * Writes here run outside a transaction, so none take a transaction token.
 * A second grant for the same product and member leaves the first row. A
 * second mode write replaces the mode. Inserting a product row that is
 * already there throws, and so does any other store failure. The service
 * does not read a store error code.
 */

import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';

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

/**
 * One member's contact fields for the grants list: the member id as a hex
 * string, and `email` and `verified_phone_e164` as stored. A field the
 * account does not hold is left out. No other field of the account is read.
 */
export type StoredGrantContact = {
  user_id: string;
  email?: unknown;
  verified_phone_e164?: unknown;
};

/**
 * One group per stored `market` value, as stored: a missing or null market
 * is one group under null, and no case or padding is folded (the summary
 * service folds). `count` is the number of accounts in the group. Groups
 * come in no fixed order.
 */
export type MemberMarketCount = { market: unknown; count: unknown };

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

  /*
   * Member reads (#6396 Part 10). A member is in a country set the way
   * `mergeMarketScope` reads it: head office (`'all'`) takes every account;
   * a country set takes the accounts whose `market` is one of its codes, and
   * an account with no market (missing or null) when the set holds the home
   * market. Member ids cross the port as hex strings. An empty id list or an
   * empty country set matches no account. The services refuse an empty
   * assignment, and skip an empty grants list, before they call here.
   */

  /**
   * The contact fields of each listed member that still has an account, in
   * no order, bounded by `maxTimeMS`. Every market counts. Throws when the
   * store cannot be read or the read passes `maxTimeMS`, never an empty
   * list for that.
   */
  abstract findGrantContacts(
    userIds: readonly string[],
    maxTimeMS: number,
  ): Promise<StoredGrantContact[]>;

  /**
   * The ids of the listed members whose account is in `countrySet`, in no
   * order, bounded by `maxTimeMS`. Throws when the store cannot be read or
   * the read passes `maxTimeMS`, never an empty list for that.
   */
  abstract listMemberIdsInCountries(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    maxTimeMS: number,
  ): Promise<string[]>;

  /**
   * How many of the listed members have an account in `countrySet`, bounded
   * by `maxTimeMS`. Throws when the store cannot be read or the read passes
   * `maxTimeMS`, never zero for that.
   */
  abstract countMembersInCountries(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    maxTimeMS: number,
  ): Promise<number>;

  /**
   * Whether the member has an account in `countrySet`. An id nobody holds is
   * false. Not time-bounded. Throws when the store cannot be read, never
   * false for that.
   */
  abstract memberExistsInCountries(
    userId: string,
    countrySet: AdminCountrySet,
  ): Promise<boolean>;

  /**
   * The accounts in `countries` that are not switched off (`disabled` is not
   * true), one group per stored market, bounded by `maxTimeMS`. Throws when
   * the store cannot be read or the read passes `maxTimeMS`, never an empty
   * list for that.
   */
  abstract countMembersByMarket(
    countries: readonly string[],
    maxTimeMS: number,
  ): Promise<MemberMarketCount[]>;
}
