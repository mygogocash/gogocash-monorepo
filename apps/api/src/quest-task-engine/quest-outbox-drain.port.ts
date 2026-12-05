import type { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The transaction the outbox drain opens. On MongoDB only: the award inside
 * it (`QuestTaskProgressService.applyOutboxInSession`) still writes through
 * the native session, so the drain keeps a MongoDB transaction whatever
 * `DATA_STORE` says (#6403 Part 3c-1).
 */
export const QUEST_OUTBOX_DRAIN_TRANSACTION_PORT = Symbol(
  'QUEST_OUTBOX_DRAIN_TRANSACTION_PORT',
);

/**
 * An outbox row as the drain reads it: every stored field, as the schema
 * casts it, with ids still ObjectIds and dates still Dates. An empty object
 * inside `payload` is kept: the drain hands this row to the award, which
 * read the hydrated document's payload as stored.
 */
export type QuestOutboxDrainRow = {
  _id: Types.ObjectId;
  source_type: string;
  source_event_id: string;
  aggregate_id: string;
  event_type: string;
  transition_version: number;
  occurred_at: Date;
  payload: Record<string, unknown>;
  status: string;
  attempts: number;
  lease_token?: string;
  lease_expires_at?: Date;
  available_at?: Date;
  completed_at?: Date;
  last_error?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** The id and status of a source event's ingestion row. */
export type QuestEventIngestionState = {
  _id: Types.ObjectId;
  status: string;
};

/**
 * `'applied'`: the insert-if-absent write ran (it stored the row, or the key
 * already held one, whose status, error code and other business fields it
 * left as they were; the schema's timestamps still write that row's
 * `updatedAt`). `'duplicate'`: the store refused the insert as a duplicate
 * key, so another writer stored the row.
 */
export type IngestionRetryableInsert = 'applied' | 'duplicate';

/** What a double reversal did, as `reverseQuestTaskAdDoubleIfAwardReversed` answers it. */
export type AdDoubleReversal = {
  reversed: boolean;
  points: number;
  created: boolean;
};

/**
 * The quest outbox drain's port of the data-access layer (#6403 Part 3c-1).
 * `QuestOutboxConsumerService` reads and writes `quest_outbox`,
 * `quest_event_ingestions` and the Point ledger's ad-double reversal only
 * through it. `MongoQuestOutboxDrainAdapter` is the MongoDB side.
 *
 * The drain is a money path: the award it commits pays quest points. The
 * row claim (lease, owned read, completion, release) decides whether an
 * event is paid, so a claim that two drains both win, or a completion that
 * survives a rolled-back award, is a money effect.
 *
 * Every method throws when the store fails. None answers `null`, `false` or
 * `'duplicate'` for a store that is down.
 */
export abstract class QuestOutboxDrainPort {
  /**
   * Claims the oldest due row by `createdAt` (a row with no `createdAt`
   * first): a `pending` or `retryable` row whose `available_at` is at or
   * before `now` or absent (never one whose `available_at` is null), or a
   * `leased` row whose `lease_expires_at` is at or before `now`. Marks it
   * `leased` with `leaseToken` and `leaseExpiresAt`, adds one to `attempts`
   * and removes `last_error`, in one compare-and-set, and answers the row as
   * it is after the write. `null` when no row is due. Two claims never take
   * the same row while its lease holds.
   */
  abstract claimNext(
    leaseToken: string,
    now: Date,
    leaseExpiresAt: Date,
  ): Promise<QuestOutboxDrainRow | null>;

  /**
   * The row `id` while it is still `leased` with `leaseToken`, read in the
   * run of `tx`, so it sees what the run wrote and keeps the run's snapshot.
   * `null` when another drain took the lease or a writer moved the status.
   */
  abstract findOwned(
    id: Types.ObjectId,
    leaseToken: string,
    tx: TransactionToken,
  ): Promise<QuestOutboxDrainRow | null>;

  /**
   * Marks the row `completed` at `completedAt` and removes its lease token,
   * lease expiry and last error, in the run of `tx`, only while it is still
   * `leased` with `leaseToken`. `true` when exactly that row matched. The
   * write commits or rolls back with the run. A duplicate key the store
   * raises ends the run (`DuplicateKeyError`).
   */
  abstract complete(
    id: Types.ObjectId,
    leaseToken: string,
    completedAt: Date,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * Gives the row back after a failed drain, outside any transaction: marks
   * it `retryable`, due at `retryAt`, with `lastError`, and removes its lease
   * token and expiry, only while it is still `leased` with `leaseToken`. A
   * row another drain took, or one a writer completed, is left as it is.
   */
  abstract release(
    id: Types.ObjectId,
    leaseToken: string,
    retryAt: Date,
    lastError: string,
  ): Promise<void>;

  /**
   * The ingestion row of exactly `(sourceType, sourceEventId)`, read as the
   * schema casts it, or `null` when there is none.
   */
  abstract findIngestion(
    sourceType: string,
    sourceEventId: string,
  ): Promise<QuestEventIngestionState | null>;

  /**
   * Marks ingestion row `id` `retryable` with `errorCode`, unless it is
   * `completed`, `ignored` or `quarantined` by the time the write runs.
   */
  abstract markIngestionRetryableById(
    id: Types.ObjectId,
    errorCode: string,
  ): Promise<void>;

  /**
   * Stores a `retryable` ingestion row for `(sourceType, sourceEventId)` with
   * `errorCode` only when the key holds no row. A row already there keeps its
   * status, error code and other business fields, but the write still sets
   * its `updatedAt` (`QuestEventIngestion` enables timestamps, so Mongoose
   * adds `$set.updatedAt` to the upsert). `'duplicate'` only when the store
   * refused the insert as a duplicate key; any other refusal throws.
   */
  abstract insertIngestionRetryableIfAbsent(
    sourceType: string,
    sourceEventId: string,
    errorCode: string,
  ): Promise<IngestionRetryableInsert>;

  /**
   * Marks the ingestion row of `(sourceType, sourceEventId)` `retryable`
   * with `errorCode`, unless it is `completed`, `ignored` or `quarantined`.
   */
  abstract markIngestionRetryableByKey(
    sourceType: string,
    sourceEventId: string,
    errorCode: string,
  ): Promise<void>;

  /**
   * Takes back the rewarded-ad double of `member`'s plain quest task award
   * `identity` when the member's current award for it was reversed
   * (`reverseQuestTaskAdDoubleIfAwardReversed` on the Point ledger, outside
   * any transaction). `created` is true only for the call that wrote the
   * reversal row.
   */
  abstract reverseAdDoubleIfAwardReversed(
    member: Types.ObjectId,
    identity: string,
  ): Promise<AdDoubleReversal>;
}
