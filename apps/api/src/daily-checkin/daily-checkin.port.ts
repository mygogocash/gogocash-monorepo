import type { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The daily check-in port of the data-access layer (Neon move, #6602 Part 1).
 * It is the member's check-in rows: one row per member per Bangkok day they
 * claimed Daily Rewards. The points a claim grants are another port
 * (`PointPort`); this one never writes points.
 *
 * Every method is a query the check-in code sends today, call for call. The
 * claim's transaction runs on `TransactionPort.run`: a method that writes in
 * it takes the token.
 *
 * Ids are ObjectIds. The schema declares `user_id` as an ObjectId path, so a
 * hex string is cast to one, as the service always relied on.
 */

/** A check-in row as stored, read lean (no document methods). */
export type StoredDailyCheckin = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  /** Asia/Bangkok calendar day, `YYYY-MM-DD`. */
  day_key: string;
  /** Day key of the cycle's Day 1. */
  cycle_id: string;
  cycle_day: number;
  streak_length: number;
  /** Base points granted. */
  points: number;
  schedule_version: string;
  /** The key of the points row the same claim wrote. */
  point_idempotency_key: string;
  /** The claim fence: the day key of the claim planned from this row. */
  next_day_key?: string;
  createdAt?: Date;
};

/** A row to add, as the claim builds it. The store adds `_id` and `createdAt`. */
export type NewDailyCheckin = {
  user_id: Types.ObjectId;
  day_key: string;
  cycle_id: string;
  cycle_day: number;
  streak_length: number;
  points: number;
  schedule_version: string;
  point_idempotency_key: string;
};

export abstract class DailyCheckinPort {
  /**
   * The member's newest rows, newest day first, at most `limit` of them. With
   * `throughDay`, only rows up to and including that day. With `tx`, the read
   * runs in that transaction and sees its writes; without it, it sees
   * committed rows only.
   */
  abstract findRecentForMember(
    userId: Types.ObjectId,
    options: { limit: number; throughDay?: string },
    tx?: TransactionToken,
  ): Promise<StoredDailyCheckin[]>;

  /**
   * Inside `tx`: adds the row. The unique key on member and day refuses a
   * second row for the same day: that throws `DuplicateKeyError`, ends the
   * run, and commits nothing. A row the schema refuses (a cycle day of 8, say)
   * throws the schema's validation error. Any other failure throws as it came,
   * so a transient transaction label survives and `run` can retry. Nothing
   * commits until `run` ends.
   */
  abstract insert(row: NewDailyCheckin, tx: TransactionToken): Promise<void>;

  /**
   * Inside `tx`: writes `next_day_key` on one row. Two runs that write the same
   * row conflict, and the store re-runs the later one (the claim relies on
   * this to serialise claims planned from the same last row). A row that does
   * not exist is not an error: nothing is written.
   */
  abstract recordSuccessor(
    id: Types.ObjectId,
    nextDayKey: string,
    tx: TransactionToken,
  ): Promise<void>;

  /** Every row of the member, oldest day first, outside any transaction. */
  abstract listForMember(userId: Types.ObjectId): Promise<StoredDailyCheckin[]>;

  /**
   * Deletes every row of the member, outside any transaction, and returns how
   * many it deleted. A store failure throws, so a caller never mistakes it
   * for "nothing to delete".
   */
  abstract deleteForMember(userId: Types.ObjectId): Promise<number>;

  /**
   * Makes the storage ready for the first claim: the collection and its
   * unique index exist (a transaction must not be what creates them). Safe to
   * call again. A failure throws.
   */
  abstract ensureStorage(): Promise<void>;
}
