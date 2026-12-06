import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The Point ledger as the rewarded-ad double reads and writes it (#6403
 * Part 14a). `RewardedAdsDoubleService` and `ad-double-reversal.ts` reach the
 * ledger only through this port; `MongoAdDoubleLedgerAdapter` is the MongoDB
 * side, and every adapter runs the shared contract in
 * `ad-double-ledger.port.contract.ts`.
 *
 * The port sends the reads and the one write the double makes. It decides
 * nothing: which grant may be doubled, whether a double is reversed, and the
 * reversal's amount stay with the callers.
 *
 * Member ids are the ObjectIds the callers hold today; a store that keeps
 * them another way maps them in its adapter. A store failure is a thrown
 * error from every method, never null, an empty list or `'exists'`.
 */

/** A ledger row as stored. Only the fields the double reads are named. */
export type AdLedgerRow = {
  readonly user_id?: unknown;
  readonly point?: unknown;
  readonly type?: unknown;
  readonly action?: unknown;
  readonly idempotency_key?: unknown;
  readonly createdAt?: unknown;
  readonly [field: string]: unknown;
};

/** The add rows a member may double on one day (`listOffers`). */
export type GrantCandidateQuery = {
  readonly member: Types.ObjectId;
  /** The source actions a double may take back from. */
  readonly actions: readonly string[];
  /** Created at or after `from`, and strictly before `to`. */
  readonly from: Date;
  readonly to: Date;
  /** At most this many rows, the newest first. */
  readonly limit: number;
};

/** The reversal row a double's reversal books, as the reversal builds it. */
export type AdDoubleReversalRow = {
  readonly user_id: unknown;
  readonly conversion_id: number;
  readonly point: number;
  readonly type: 'remove';
  readonly action: string;
  readonly idempotency_key: string;
};

export abstract class AdDoubleLedgerPort {
  /**
   * The row stored under this exact idempotency key, every field as stored
   * (no value read through the schema), or null.
   */
  abstract rowByKey(key: string): Promise<AdLedgerRow | null>;

  /**
   * The member's `add` rows of the given actions created in
   * `[from, to)`, newest first, at most `limit` of them, every field as
   * stored.
   */
  abstract grantCandidates(query: GrantCandidateQuery): Promise<AdLedgerRow[]>;

  /** Every row whose idempotency key is one of `keys`, every field as stored. */
  abstract rowsByKeys(keys: readonly string[]): Promise<AdLedgerRow[]>;

  /**
   * The member's rows whose idempotency key starts with `keyPrefix` (from
   * the prefix itself up to, not including, the prefix followed by U+FFFF),
   * every field as stored. The award read narrows them further.
   */
  abstract awardRows(
    member: Types.ObjectId,
    keyPrefix: string,
  ): Promise<AdLedgerRow[]>;

  /**
   * The row stored under this exact key, its values read through the
   * ledger's schema as MongoDB's Mongoose reads them (a point stored as text
   * is a number; a member id stays as stored), or null. With a token, it reads inside that
   * transaction and sees the transaction's own writes.
   */
  abstract entryByKey(
    key: string,
    tx: TransactionToken | null,
  ): Promise<AdLedgerRow | null>;

  /**
   * Books the reversal row under its key if no row holds that key, and
   * answers `'created'` only when this call inserted it. A row already at the
   * key is left exactly as it is, whatever it holds, and the answer is
   * `'exists'`. Outside a transaction, a store duplicate (a rival booked the
   * key between the store's check and its insert) is `'exists'` too. Inside
   * one, the store's duplicate error is thrown unchanged: the transaction is
   * then aborted, and its caller retries. Any other failure throws.
   */
  abstract insertReversal(
    row: AdDoubleReversalRow,
    tx: TransactionToken | null,
  ): Promise<'created' | 'exists'>;
}
