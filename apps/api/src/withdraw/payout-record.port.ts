import type { ClientSession, Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type {
  PayoutRecordDraft,
  PayoutRecordKind,
  PayoutRecordOrigin,
  PayoutRecordOriginRef,
} from './payout-record';

/**
 * A row as the store holds it: every field the read returns, each with its
 * stored type (an ObjectId stays an ObjectId, a Decimal128 amount stays a
 * Decimal128, a date stays a Date). Nothing is cast or filled in.
 */
export type PayoutStoredRow = Record<string, unknown>;

/** How the dual-write finds one source row: by `_id`, or by its payout key. */
export type PayoutSourceMatch =
  | { _id: Types.ObjectId }
  | { referral_bonus_payout_key: string }
  | { quest_payout_key: string };

/**
 * Where a dual-write command runs. With `tx`, inside that transaction, so it
 * commits and aborts with it. Without `tx` but with `idleSession` (a session
 * of the caller that has no open transaction), on that session, at once.
 * With neither, on no session, at once.
 */
export type PayoutRecordScope = Readonly<{
  tx: TransactionToken | null;
  idleSession?: ClientSession;
}>;

/**
 * #6405 Part 7: the storage of the payout ledger (`payout_records`) and the
 * reads of its two source collections (`conversions`, `walletadjustments`)
 * that the S2b dual-write (`payout-record-dual-write.ts`) and the S2a sync
 * (`payout-record-sync.ts`) make. `MongoPayoutRecordAdapter` is the only file
 * that names those collections' handles.
 *
 * A record is keyed by its origin (`origin_collection` with `origin_id`):
 * the unique index `uniq_payout_record_origin` keeps one record per origin,
 * once the sync's apply step has built it. Amounts are stored exactly as the
 * draft holds them (Decimal128). The port never deletes a record and never
 * writes a source row. Every failure of the store rejects with the store's
 * own error.
 *
 * Methods that take a `scope` run where it says (`PayoutRecordScope`). Every
 * write takes one explicitly, so a write inside a run cannot leave out its
 * token by omission: the dual-write passes its scope, and the sync passes
 * `null` (no session, at once, as with `{ tx: null }`).
 */
export abstract class PayoutRecordPort {
  /**
   * Whether `payout_records` holds an index named `uniq_payout_record_origin`
   * that is unique and has exactly the key `{ origin_collection: 1,
   * origin_id: 1 }`, in that order. False when the collection does not
   * exist yet (MongoDB's NamespaceNotFound); any other failure rejects.
   */
  abstract hasOriginIndex(): Promise<boolean>;

  /**
   * The stored `_id` of the first row of `origin` that `match` matches
   * (natural order, one row read), as stored; undefined when none matches.
   */
  abstract findSourceId(
    origin: PayoutRecordOrigin,
    match: PayoutSourceMatch,
    scope: PayoutRecordScope,
  ): Promise<unknown>;

  /**
   * The first record whose `origin_collection` and `origin_id` equal
   * `origin`'s (one row read), every stored field included; undefined when
   * there is none.
   */
  abstract findRecord(
    origin: Readonly<{
      origin_collection: PayoutRecordOrigin;
      origin_id: Types.ObjectId;
    }>,
    scope: PayoutRecordScope,
  ): Promise<PayoutStoredRow | undefined>;

  /**
   * The row of `origin` with `_id` equal to `id` (one row read), with only
   * the fields of that origin's mapping projection
   * (`PAYOUT_CONVERSION_PROJECTION` for `conversions`,
   * `PAYOUT_WALLET_PROJECTION` for `walletadjustments`) that the row holds;
   * undefined when there is none.
   */
  abstract findSourceRow(
    origin: PayoutRecordOrigin,
    id: Types.ObjectId,
    scope: PayoutRecordScope,
  ): Promise<PayoutStoredRow | undefined>;

  /**
   * Stores `draft` as the record of its origin, with `first_synced_at` and
   * `last_synced_at` both set to `now`, when the origin has no record yet,
   * and answers true. When it has one, writes nothing to it and answers
   * false. The same draft sent twice stores one record. Two inserts of one
   * origin at once store one record only while the unique origin index is
   * built: inside two transactions, the later one fails as a write conflict
   * (a transient error, so its transaction runs again after the first
   * commits) and then answers false. Without the index they can store two.
   */
  abstract insertRecord(
    draft: PayoutRecordDraft,
    now: Date,
    scope: PayoutRecordScope | null,
  ): Promise<boolean>;

  /**
   * Compare-and-set: sets `status` to `to` and `last_synced_at` to `now` on
   * the record of `origin` whose stored status is `from`, and answers true.
   * When that record does not hold `from` (or there is none), writes nothing
   * and answers false. Of two moves of one record from the same status at
   * once, one answers true.
   */
  abstract moveRecordStatus(
    origin: PayoutRecordOriginRef,
    from: string,
    to: string,
    now: Date,
    scope: PayoutRecordScope | null,
  ): Promise<boolean>;

  /**
   * Compare-and-set: sets `kind` to `to` and `last_synced_at` to `now` on the
   * record of `origin` whose stored kind is `from`, and answers true. When
   * that record does not hold `from` (or there is none), writes nothing and
   * answers false. Of two moves of one record from the same kind at once,
   * one answers true.
   */
  abstract moveRecordKind(
    origin: PayoutRecordOriginRef,
    from: string,
    to: PayoutRecordKind,
    now: Date,
    scope: PayoutRecordScope | null,
  ): Promise<boolean>;

  /**
   * Up to `limit` records, every stored field included, in ascending `_id`
   * order: from the first when `after` is undefined, else only those whose
   * `_id` is greater than `after`. A `limit` below 1 answers no rows.
   */
  abstract pageRecords(
    after: unknown,
    limit: number,
  ): Promise<PayoutStoredRow[]>;

  /**
   * Up to `limit` conversions that are payouts (`PAYOUT_CONVERSION_FILTER`:
   * a synthetic payout offer name, or the quest reward flag), with only the
   * fields of `PAYOUT_CONVERSION_PROJECTION` each holds, in ascending `_id`
   * order: from the first when `after` is undefined, else only those whose
   * `_id` is greater than `after`. A `limit` below 1 answers no rows.
   */
  abstract pagePayoutConversions(
    after: unknown,
    limit: number,
  ): Promise<PayoutStoredRow[]>;

  /**
   * Up to `limit` wallet adjustments, every one, with only the fields of
   * `PAYOUT_WALLET_PROJECTION` each holds, in ascending `_id` order: from
   * the first when `after` is undefined, else only those whose `_id` is
   * greater than `after`. A `limit` below 1 answers no rows.
   */
  abstract pageWalletAdjustments(
    after: unknown,
    limit: number,
  ): Promise<PayoutStoredRow[]>;

  /**
   * Builds the indexes of `PAYOUT_RECORD_INDEXES`, in that order, each with
   * its name and key, the first unique: `uniq_payout_record_origin`, then
   * `payout_record_user_type_time`. Building one that is already there
   * succeeds. The first failure rejects and the rest is not tried.
   */
  abstract buildRecordIndexes(): Promise<void>;
}
