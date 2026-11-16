import type { Types } from 'mongoose';

/**
 * The problem report port of the data-access layer (Neon move, #6400 Part 1).
 * It holds two things: the one settings row (the address Send to Super Admin
 * goes to) and the record of each report sent (the claim the 50-a-day ceiling
 * counts). The mail itself, and every check on a report, stay in the service.
 *
 * Every method is a query the service sends today, call for call. None runs
 * in a transaction, so none takes a token.
 *
 * Ids of records are ObjectIds: the time inside one is what the daily ceiling
 * counts by. The settings row has the fixed string id `singleton`.
 */

/** The settings row as stored, read lean (no document methods). */
export type StoredProblemReportSettings = {
  _id: string;
  /** The one address problem reports go to; null (or absent) when none is set. */
  email?: string | null;
  /** The admin id of whoever saved it last. */
  updated_by?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A record to add, as the send builds it. The store adds `createdAt`. */
export type NewProblemReportRecord = {
  /** Chosen by the caller: the send needs it for the email's idempotency key. */
  _id: Types.ObjectId;
  admin_id: string;
  route: string;
  error_code: string | null;
  request_id: string | null;
};

export abstract class ProblemReportPort {
  /**
   * The settings row, or `null` when none was ever written. The read carries
   * a time limit; a store failure throws, so a caller never mistakes it for
   * "no address set".
   */
  abstract findSettings(): Promise<StoredProblemReportSettings | null>;

  /**
   * Sets the address (`null` clears it) and who set it, on the one settings
   * row, creating it when absent. There is never a second row. Answers the
   * row after the write. Two first calls at once leave one row; the loser
   * is not an error. A store failure throws.
   */
  abstract setAddress(
    email: string | null,
    updatedBy: string,
  ): Promise<StoredProblemReportSettings | null>;

  /**
   * How many records were written at or after `since`, counted by the time
   * inside each `_id`, to the second. The read carries a time limit.
   */
  abstract countRecordsSince(since: Date): Promise<number>;

  /**
   * Adds one record. A row the schema refuses (no `route`, say) throws the
   * schema's validation error. A store failure throws.
   */
  abstract insertRecord(row: NewProblemReportRecord): Promise<void>;

  /**
   * Deletes the one record with this id. An id that is not there is not an
   * error. A store failure throws.
   */
  abstract deleteRecord(id: Types.ObjectId): Promise<void>;
}
