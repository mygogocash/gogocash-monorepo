import type { TopBrandConfigLike } from './top-brand.contract';

/**
 * The top-brand membership port of the data-access layer (Neon move, #6463
 * Part 6). The curated Top brands config and the offers' `extra_store` flag
 * go through it. `MongoTopBrandMembershipAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in
 * `top-brand-membership.port.contract.ts`.
 *
 * The config is one document per market, but these methods never pick a
 * market: they act on the first document the store returns with no sort, as
 * the Brand Info Top Brand toggle always has. A store with no stable first row
 * must keep one. Ids cross as strings, the offer's own id as the admin sends
 * it. No Mongoose document and no BSON value crosses the port.
 *
 * The rules (a trimmed id, the cap, which lists take the offer) live in
 * `top-brand-membership.ts`, over this port. Nothing here caps a list or
 * refuses an id. Every write runs outside a transaction and takes no token. A
 * store failure throws and is never turned into an empty answer, so a caller
 * cannot read "the store is down" as "the offer is not a member".
 */

/** The three lists `replaceLists` writes. Each entry's cashback is always empty. */
export type TopBrandWrittenLists = {
  brands: { offerId: string; cashback: string }[];
  brandsDesktop: { offerId: string; cashback: string }[];
  brandsMobile: { offerId: string; cashback: string }[];
};

export abstract class TopBrandMembershipPort {
  /**
   * The three curated lists of the first config document, as stored, or null
   * when the store holds no document. A list the document never held is
   * absent from the row, which is not the same as an empty list: the rules
   * read an absent device list as "use `brands`" and an empty one as "cleared
   * on purpose". Nothing is capped, trimmed or normalised here. The row has
   * no id, market or timestamp. Throws when the store cannot be read.
   */
  abstract findLists(): Promise<TopBrandConfigLike | null>;

  /**
   * Removes every entry whose `offerId` is this id from all three lists of the
   * first config document, and changes no other document and no other entry.
   * A list that never existed stays absent. Creates no document when the
   * store holds none. An id no list holds is not an error. Throws when the
   * store refuses the write.
   */
  abstract removeOffer(offerId: string): Promise<void>;

  /**
   * Replaces the three lists of the first config document with these, and
   * creates the document when the store holds none. Replaces, never appends:
   * what the caller sends is what is stored, entry for entry, an empty list
   * included. Changes no other document and no offer. Throws when the store
   * refuses the write.
   */
  abstract replaceLists(lists: TopBrandWrittenLists): Promise<void>;

  /**
   * Makes exactly the named offers the offers that carry `extra_store`: each
   * named offer is flagged on, and every other flagged offer is flagged off.
   * An offer that is not named and was never flagged is not written. An id
   * that names no offer is ignored and creates no row, so naming no offer, or
   * only ids that match none, flags every offer off. Changes no other field
   * and no config document. On MongoDB it is two writes, the flags on first
   * and then the others off, or one write when no valid id is named; no
   * transaction joins them, so when the second fails the first stays. Throws
   * when the store refuses a write.
   */
  abstract setExtraStoreMembers(offerIds: readonly string[]): Promise<void>;
}
