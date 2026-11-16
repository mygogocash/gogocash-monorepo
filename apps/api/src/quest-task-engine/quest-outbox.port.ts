import type { Types } from 'mongoose';

/**
 * The QuestOutbox port of the data-access layer (Neon move, #6403 Part 1).
 * Unlocked callers read and write `quest_outbox` only through it.
 * `MongoQuestOutboxAdapter` is the MongoDB side. No method opens a
 * transaction or takes a lock.
 *
 * An outbox row is what the consumer later turns into a point award, so a
 * lost row or a second row for the same source event is a money effect.
 * The unique key is `(source_type, source_event_id)`.
 *
 * Two insert-if-absent writes, because the callers do not send the same
 * command today:
 * - `createIfAbsent` is `create`. A duplicate key answers `{ created: false }`
 *   and does not throw. That is where the partner callers treated E11000 as
 *   "already there".
 * - `upsertIfAbsent` is `updateOne` on that unique key with `$setOnInsert`
 *   and `upsert: true`. `{ created: false }` means the key was already
 *   there (`upsertedCount` is not 1), including a duplicate the store
 *   raises. The stored row is not overwritten.
 *
 * Any other failure throws. Neither method answers `{ created: false }`
 * for a store that is down.
 *
 * Ids inside rows stay ObjectIds. Reads that were lean stay lean, so the
 * value is a plain object.
 */

/** The fields every insert-if-absent write stores. */
export type QuestOutboxWrite = {
  source_type: string;
  source_event_id: string;
  aggregate_id: string;
  event_type: string;
  transition_version: number;
  occurred_at: Date;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  available_at: Date;
};

/** Whether this call stored a new row. */
export type QuestOutboxInsertResult = {
  readonly created: boolean;
};

export abstract class QuestOutboxPort {
  /**
   * Inserts `row` with `create`. `{ created: false }` when the unique key
   * already holds a row. The existing row is left as it was. Any other
   * failure throws.
   */
  abstract createIfAbsent(
    row: QuestOutboxWrite,
  ): Promise<QuestOutboxInsertResult>;

  /**
   * Inserts `row` only when `(source_type, source_event_id)` is absent:
   * `updateOne` on that pair, `$setOnInsert` of `row`, `upsert: true`.
   * `{ created: true }` only when this call stored the row. A row that was
   * already there, including one a concurrent insert won, answers
   * `{ created: false }` and is not changed. Any other failure throws.
   */
  abstract upsertIfAbsent(
    row: QuestOutboxWrite,
  ): Promise<QuestOutboxInsertResult>;

  /**
   * Whether a row exists for `sourceEventId`, or for the legacy pattern
   * (a Mongo `$regex` source, the partner `:vN` ids). The exact read runs
   * first. The legacy read runs only when the exact read misses. A store
   * failure throws, so a caller never treats it as "no row".
   */
  abstract hasSourceEventOrLegacy(
    sourceType: string,
    sourceEventId: string,
    legacyPattern: string,
  ): Promise<boolean>;

  /**
   * The `source_event_id` values among `sourceEventIds` that already have a
   * row of `sourceType`. One `find` with `$in`, lean, projecting the id
   * only. The answer is those ids and no others: not one short, not one
   * extra. Order is not part of the promise. A store failure throws.
   */
  abstract findExistingSourceEventIds(
    sourceType: string,
    sourceEventIds: readonly string[],
  ): Promise<string[]>;

  /**
   * Up to `limit` retryable rows, soonest `available_at` then `createdAt`,
   * as their `_id`s. A pending, leased, completed or quarantined row is not
   * included. `limit` is the count, not one more and not one less. A store
   * failure throws.
   */
  abstract findRetryableIds(limit: number): Promise<Types.ObjectId[]>;

  /**
   * Sets `available_at` to now on the given rows that are still
   * `retryable`, and returns how many it changed. A row whose status is no
   * longer retryable is left alone, even when its id was passed in. An
   * empty list changes nothing and sends no update. A store failure throws.
   */
  abstract requeueRetryable(ids: readonly Types.ObjectId[]): Promise<number>;
}
