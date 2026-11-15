import type { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The Point port of the data-access layer (Neon move, #6558 Draft 1). It is
 * the member's points: one row per amount added or removed.
 *
 * Draft 1 has two methods and no caller. They are the two queries the daily
 * check-in claim sends today: read the row that holds an idempotency key, and
 * add a row. Nothing else of `PointService` is behind this port.
 *
 * Ids are assumed to be ObjectIds. The schema does not enforce it: `user_id`
 * and `referral_id` are Mixed paths, so Mongoose never casts a string id and a
 * stored row may hold a string (`audit/mixed-object-id-paths.ts`). A row is
 * returned as stored, so an id that was stored as a string comes back as a
 * string and never matches an ObjectId.
 */

/** A Point row as stored. Legacy rows have no `idempotency_key`. */
export type StoredPoint = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  referral_id?: Types.ObjectId;
  conversion_id?: number;
  /** Points to add or remove. The schema does not enforce whole numbers. */
  point: number;
  /** `add` or `remove`. The schema holds a plain string. */
  type: string;
  /** What earned or spent them, such as `daily_checkin`. */
  action: string;
  idempotency_key?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A row to add, as the daily check-in claim builds it. A live writer always passes a key. */
export type NewPoint = {
  user_id: Types.ObjectId;
  referral_id?: Types.ObjectId;
  conversion_id?: number;
  /**
   * Points to add or remove. The caller must pass a whole number
   * (`docs/migration/money-rule.md`: "Points are whole numbers."). The port
   * does not check it and stores what it is given: MongoDB stores 1.5 as it
   * is, and would store NaN too, though Mongoose's Number cast refuses NaN
   * (checked). Refusing a fraction is a behaviour decision still open.
   */
  point: number;
  type: string;
  action: string;
  /** A non-empty string. An empty key is refused with `InvalidPointKeyError`. */
  idempotency_key: string;
};

/**
 * A key that is not a non-empty string reached the port. It is a programming
 * error, not a duplicate: an empty key is outside the unique index, so it
 * would give no idempotency at all. It is thrown before any query is sent and
 * is not a `DuplicateKeyError`.
 */
export class InvalidPointKeyError extends Error {
  constructor(key: unknown) {
    super(
      `A point idempotency key must be a non-empty string, got ${
        key === null ? 'null' : typeof key
      }${typeof key === 'string' ? ' of length 0' : ''}.`,
    );
    this.name = 'InvalidPointKeyError';
  }
}

/** Throws `InvalidPointKeyError` unless `key` is a non-empty string. */
export function assertPointKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || key === '')
    throw new InvalidPointKeyError(key);
}

/**
 * The unique key on `idempotency_key` refused a row inside a transaction. The
 * transaction is already dead. It is a `DuplicateKeyError`, so `run` rejects
 * with it after one attempt and a caller that wants a "duplicate" answer
 * catches it outside `run`.
 */
export class PointKeyTakenError extends DuplicateKeyError {
  constructor(options?: { cause?: unknown }) {
    super('A point row already holds this idempotency key.', options);
    this.name = 'PointKeyTakenError';
  }
}

export abstract class PointPort {
  /**
   * The row that holds this idempotency key, or null. A row with no key (a
   * legacy row) is never found: a key that is not a non-empty string (empty,
   * undefined, null) throws `InvalidPointKeyError` before any query, so no
   * lookup can reach a keyless row. With `tx`, the read runs in that transaction and sees its writes; without
   * it, it sees committed rows only.
   */
  abstract findByKey(
    key: string,
    tx?: TransactionToken,
  ): Promise<StoredPoint | null>;

  /**
   * Inside `tx`: adds the row and returns it as stored, with its `_id`. A row
   * the unique key refuses throws `PointKeyTakenError`. Any other failure
   * throws as it came, unchanged, so a transient transaction label survives
   * and `run` can retry. A key that is not a non-empty string throws
   * `InvalidPointKeyError` before any write, because an empty key is outside
   * the unique index and would give no idempotency. Nothing commits until `run` ends.
   */
  abstract insert(row: NewPoint, tx: TransactionToken): Promise<StoredPoint>;
}
