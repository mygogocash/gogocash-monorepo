import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import type { FeeSingleton } from 'src/point/referral-bonus-hook';
import type { MergeLinkLoader, MergeLinkRow } from 'src/user/merged-account';

import type {
  ConversionCapIdentity,
  OfferMaxCapIndex,
} from './conversion-offer-identity.util';

/** A stored row, or a document to store, as plain fields. */
export type PartnerReversalRow = Record<string, unknown>;

/** What `createLineOnce` did: this call stored the line, or one was there. */
export type LineWriteOutcome = 'created' | 'existed';

/** What a marker write did: it changed the order, or its guard refused. */
export type MarkerWriteOutcome = 'changed' | 'unchanged';

/**
 * #6405 Part 34b: the reads and writes `withdraw/partner-reversal-line.ts`
 * sends for a reversed partner order (the take-back and restore lines and the
 * order's open take-back marker). `MongoPartnerReversalAdapter` is the only
 * file that holds the models; nothing injects this port until PR C moves the
 * helper onto it.
 *
 * Every method takes `tx` first. A token runs the call in the caller's
 * transaction (MongoDB: `{ session }` as the last argument, read only by the
 * adapter through `mongoSessionOf`). `null` sends the call with no options at
 * all, exactly as the helper sends it without a session today. The helper
 * keeps every decision: which order is the notice's, the episode, the amount,
 * the clock, the key and the verdict. This port only stores and reads.
 *
 * A spoiled token (a duplicate key ended its run, #6557) is checked first on
 * every method that takes it, before any early answer: a call with nothing to
 * read, or without its optional store, rejects with the saved
 * `DuplicateKeyError` too, and so does a merge-link loader taken earlier,
 * each time it is called.
 *
 * A store failure rejects, never answers null, an empty index or
 * `'unchanged'`. The only failure turned into an answer is the one main turns
 * into an answer: outside a transaction a duplicate key on `createLineOnce`
 * is a racing writer's line (`'existed'`) when the owner and key line is then
 * found; a duplicate on another index (the document's `_id` is another line's)
 * rejects as the store threw it. Inside one, a duplicate key ends
 * the caller's transaction as `DuplicateKeyError` and spoils the token
 * (#6557).
 */
export abstract class PartnerReversalPort {
  /**
   * The stored order the notice names, lean, or null: one `findOne` on
   * `storedRowFilter(conversion)` (an Involve notice by `conversion_id`
   * alone, any other by its canonical provider address). A notice without a
   * provider identity rejects before any read, as `storedRowFilter` does.
   */
  abstract findOrderRow(
    tx: TransactionToken | null,
    conversion: PartnerReversalRow,
  ): Promise<PartnerReversalRow | null>;

  /**
   * Opens take-back `episode` on the order `rowId`, stamping `openAt`: only
   * while no take-back is open and the stored count is the one before
   * (absent for episode 1, `episode - 1` after). Answers `'unchanged'` when
   * the guard refused, so two calls for one episode change the order once.
   */
  abstract openMarker(
    tx: TransactionToken | null,
    rowId: unknown,
    episode: number,
    openAt: Date,
  ): Promise<MarkerWriteOutcome>;

  /**
   * Closes take-back `episode` on the order `rowId` (removes its open time,
   * keeps its count): only while a take-back is open and the stored count is
   * `episode`. Answers `'unchanged'` when the guard refused.
   */
  abstract closeMarker(
    tx: TransactionToken | null,
    rowId: unknown,
    episode: number,
  ): Promise<MarkerWriteOutcome>;

  /**
   * The Fee Structure singleton (the first fee record), lean, or null when
   * there is none. Built without the fee store it answers null and sends
   * nothing (the helper's `fee_unreadable`).
   */
  abstract readFeeSingleton(tx: TransactionToken | null): Promise<FeeSingleton>;

  /**
   * The live cap fields of every partner offer these orders join, through
   * `loadOfferMaxCapIndex`: one `find` on the offers, none when no order
   * joins one (manual orders and orders without a numeric offer id).
   */
  abstract readOfferMaxCaps(
    tx: TransactionToken | null,
    identities: readonly ConversionCapIdentity[],
  ): Promise<OfferMaxCapIndex>;

  /**
   * The merge-link reader `resolveMergedUserId` walks
   * (`rawMergeLinkLoader`), in the transaction when given one. Null when the
   * port was built without the member store: the order's owner then stays
   * as stored and nothing is read.
   */
  abstract mergeLinkLoader(
    tx: TransactionToken | null,
  ): MergeLinkLoader<MergeLinkRow> | null;

  /**
   * The line with idempotency key `key` on any of `ownerIds` (the owner
   * first), lean, or null. One id is read as `user_id: id`, more as
   * `user_id: { $in: ids }`. Rejects, sending nothing, when the port was
   * built without the line store.
   */
  abstract findLine(
    tx: TransactionToken | null,
    ownerIds: readonly Types.ObjectId[],
    key: string,
  ): Promise<PartnerReversalRow | null>;

  /**
   * Stores `doc` once for `userId` and `key`. `doc` must be that member's
   * line with that key: `doc.user_id` is the ObjectId `userId` (not its hex
   * text) and `doc.idempotency_key` is `key`. Any other pair rejects with
   * `PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH` before any read or write (a
   * spoiled token is checked before that, and before the missing-store
   * check), so the answer never reports a line stored for another owner or
   * key.
   * `'existed'` when a line with that key is already on `userId` (read
   * first), otherwise the line is created and the answer is `'created'`.
   * Outside a transaction a racing writer's duplicate key answers `'existed'`
   * once a read finds the line with that key on `userId`; a duplicate key with
   * no such line (the document's `_id` is another line's) rejects as the store
   * threw it, writing nothing. Inside one a duplicate key rejects with
   * `DuplicateKeyError` and spoils the token. Any other failure rejects as
   * the store threw it. Rejects, sending nothing, when the port was built
   * without the line store.
   */
  abstract createLineOnce(
    tx: TransactionToken | null,
    userId: Types.ObjectId,
    key: string,
    doc: PartnerReversalRow,
  ): Promise<LineWriteOutcome>;
}

/** What `createLineOnce` rejects with when `doc` is not the line of `userId` and `key`. */
export const PARTNER_REVERSAL_LINE_IDENTITY_MISMATCH =
  'PartnerReversalPort.createLineOnce needs doc.user_id and doc.idempotency_key to be the userId and key it is called with.';

/** What a line read or write rejects with when the port has no line store. */
export const PARTNER_REVERSAL_LINE_STORE_MISSING =
  'PartnerReversalPort needs the WalletAdjustment model to read or write a line.';
