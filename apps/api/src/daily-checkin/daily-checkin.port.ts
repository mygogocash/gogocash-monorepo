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
   * The member's newest rows, newest day first, at most `limit` of them. A
   * `limit` of 0 means no limit, as `.limit(0)` does in MongoDB; the shared
   * contract pins it on both stores. With `throughDay`, only rows up to and
   * including that day. With `tx`, the read runs in that transaction and sees
   * its writes; without it, it sees committed rows only.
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

  /**
   * Inside `tx`: the write a member's FIRST claim (one with no earlier row)
   * makes so that two first claims for the same member conflict. A first
   * claim has no earlier row to `recordSuccessor` on, so two first claims for
   * adjacent days, started together, would each plan Day 1 from an empty read
   * (#6610). Both write the member's one fence record here; the store makes
   * the later one conflict and re-runs it, and the re-run reads the winner's
   * committed row and plans from it. It never throws `DuplicateKeyError` and
   * never ends a run: whichever way two first writes meet, the loser is
   * re-run, or both commit one after the other. Written in the run, it is
   * rolled back with it. A claim with an earlier row never calls this.
   */
  abstract fenceFirstClaim(
    userId: Types.ObjectId,
    tx: TransactionToken,
  ): Promise<void>;

  /** Every row of the member, oldest day first, outside any transaction. */
  abstract listForMember(userId: Types.ObjectId): Promise<StoredDailyCheckin[]>;

  /**
   * Deletes every row of the member, and their fence record, outside any
   * transaction, and returns how many rows it deleted (the fence is not
   * counted). A store failure throws, so a caller never mistakes it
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
