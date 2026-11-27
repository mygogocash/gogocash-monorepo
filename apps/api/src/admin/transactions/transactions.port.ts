import type { Types } from 'mongoose';

/**
 * #6405 Part 2: the conversions, withdrawals, MyCashback accounts and
 * Platform activity events that `TransactionsService` and the flag-market
 * backfill (`transaction-flag-market-backfill.ts`) read and write. They reach
 * the store only through this port; `MongoTransactionsAdapter` is the only
 * file that holds the models.
 *
 * - **Filters.** The service still builds its list, search, scope and
 *   personal-data filters (`listFilterOf`, `ownDataClauses` and the rest), in
 *   the store's query shape, so a read method takes such a filter as the
 *   service built it and sends it unchanged. Each method owns its sort, its
 *   bound and the fields it answers.
 * - **Ids.** A row id crosses as its 24 hexadecimal characters (either case
 *   reads the same row). Ids inside a row stay ObjectIds, as the store holds
 *   them; a row is a plain object, never a document.
 * - **Rows.** A read answers each row with every stored field, or with
 *   exactly the fields its method names (and the id), nothing added.
 * - **Failures.** A store failure rejects. No method answers empty, zero,
 *   null or false because the store failed.
 */

/** The two kinds of row the Transactions page lists. */
export type TransactionKind = 'conversion' | 'withdrawal';

/** A stored conversion or withdrawal: plain, every stored field, as stored. */
export type TransactionRow = Record<string, unknown>;

/**
 * A filter `TransactionsService` built for one kind of row, in the store's
 * query shape, sent as it is.
 */
export type TransactionsFilter = Record<string, unknown>;

/** A conversion read for the people it names: its id, member and sub only. */
export type ConversionPeopleRow = {
  _id: unknown;
  user_id?: unknown;
  aff_sub1?: unknown;
};

/** A withdrawal read for the people it names: its id and member only. */
export type WithdrawalPeopleRow = { _id: unknown; user_id?: unknown };

/** A row read for its id alone. */
export type TransactionIdRow = { _id: unknown };

/** A MyCashback account: its id and its buyer id (the phone sub) only. */
export type MyCashbackAccountRow = { _id: Types.ObjectId; buyerId?: unknown };

/** A conversion or withdrawal read for its market: its id and market only. */
export type TransactionMarketRow = { _id?: unknown; market?: unknown };

/**
 * A `transaction.flag` Platform activity event as the backfill reads it: its
 * id, the kind of row it names and that row's id only.
 */
export type TransactionFlagEvent = {
  _id: unknown;
  entity_type?: unknown;
  entity_id?: unknown;
};

export abstract class TransactionsPort {
  /**
   * At most `limit` of the conversions `filter` matches, newest purchase
   * (`datetime_conversion`) first, each with every stored field.
   */
  abstract listConversions(
    filter: TransactionsFilter,
    limit: number,
  ): Promise<TransactionRow[]>;

  /** How many conversions `filter` matches. */
  abstract countConversions(filter: TransactionsFilter): Promise<number>;

  /**
   * At most `limit` of the withdrawals `filter` matches, newest request
   * (`createdAt`) first, each with every stored field.
   */
  abstract listWithdrawals(
    filter: TransactionsFilter,
    limit: number,
  ): Promise<TransactionRow[]>;

  /** How many withdrawals `filter` matches. */
  abstract countWithdrawals(filter: TransactionsFilter): Promise<number>;

  /**
   * The conversion or withdrawal with this id, every stored field; null when
   * that kind has no row with it. A row of the other kind with the same id is
   * never answered.
   */
  abstract findTransaction(
    kind: TransactionKind,
    id: string,
  ): Promise<TransactionRow | null>;

  /** The conversions `filter` matches, each with its id, member and sub only. */
  abstract findConversionPeople(
    filter: TransactionsFilter,
  ): Promise<ConversionPeopleRow[]>;

  /** The withdrawals `filter` matches, each with its id and member only. */
  abstract findWithdrawalPeople(
    filter: TransactionsFilter,
  ): Promise<WithdrawalPeopleRow[]>;

  /**
   * Whether `filter` matches a conversion: a list of at most one matching
   * row, with its id only; empty when none matches.
   */
  abstract probeConversions(
    filter: TransactionsFilter,
  ): Promise<TransactionIdRow[]>;

  /**
   * Whether `filter` matches a withdrawal: a list of at most one matching
   * row, with its id only; empty when none matches.
   */
  abstract probeWithdrawals(
    filter: TransactionsFilter,
  ): Promise<TransactionIdRow[]>;

  /**
   * The MyCashback accounts whose buyer id is exactly one of `buyerIds` (no
   * case or space folding), each with its id and buyer id only.
   */
  abstract findMyCashbackAccounts(
    buyerIds: readonly string[],
  ): Promise<MyCashbackAccountRow[]>;

  /**
   * An admin's Flag on a row that is not flagged: sets the flag with the
   * admin's source (`flag_source: 'admin'`) and the admin's note, sent with
   * the flag on, in one compare-and-set, and answers the row as it is after.
   * Answers null and writes nothing when the row is gone or already flagged,
   * so a flag another writer set first is never relabelled.
   */
  abstract flagIfNotFlagged(
    kind: TransactionKind,
    id: string,
    reason: string,
  ): Promise<TransactionRow | null>;

  /**
   * An admin's Flag on a row that is already flagged: keeps the flag and its
   * source (none is added) and writes only the admin's note, sent with the
   * flag on. Answers the row as it is after; null when the row is gone.
   */
  abstract writeFlagNote(
    kind: TransactionKind,
    id: string,
    reason: string,
  ): Promise<TransactionRow | null>;

  /**
   * An admin's Remove flag: clears the flag and its source and writes the
   * admin's note, sent with the flag off; the system's own reason
   * (`flag_reason`) is untouched. Answers the row as it is after.
   *
   * With `refuseSystemFlag`, a row whose flag the store reads as the
   * system's (`systemFlagMongoMatch`, decided by the store at the write) is
   * not written. Null when nothing was written: the row is gone, or, with
   * `refuseSystemFlag`, its flag is the system's.
   */
  abstract removeFlag(
    kind: TransactionKind,
    id: string,
    reason: string,
    options: { refuseSystemFlag: boolean },
  ): Promise<TransactionRow | null>;

  /**
   * The market of the conversion or withdrawal with this id: the row's id
   * and market only; null when that kind has no row with it.
   */
  abstract findRowMarket(
    kind: TransactionKind,
    id: string,
  ): Promise<TransactionMarketRow | null>;

  /**
   * The `transaction.flag` events on a conversion or a withdrawal that name
   * no market yet (`TRANSACTION_FLAG_MARKET_BACKFILL_FILTER`), each with its
   * id, kind and row id only, streamed: never all held at once, in no set
   * order. A store failure rejects the iteration.
   */
  abstract flagEventsWithoutMarket(): AsyncIterable<TransactionFlagEvent>;

  /**
   * Stamps the event with this market while it still names none, and writes
   * nothing else. True when this call stamped it; false when it names a
   * market already (another writer stamped it after it was read) or is gone.
   * `eventId` is the id as `flagEventsWithoutMarket` answered it.
   */
  abstract stampFlagEventMarket(
    eventId: unknown,
    market: string | string[],
  ): Promise<boolean>;
}
