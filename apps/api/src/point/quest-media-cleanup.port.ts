import type { Types } from 'mongoose';

import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import type { QuestMediaCleanup } from './schemas/quest-media-cleanup.schema';

/** One stored clean-up tombstone, as a plain row. */
export type QuestMediaCleanupRow = QuestMediaCleanup & { _id: Types.ObjectId };

/**
 * One tombstone to journal: one command-owned object of one clean-up key.
 * The service checks the asset and computes the payload hash before it asks.
 */
export type QuestMediaCleanupTombstone = {
  questId: Types.ObjectId;
  cleanupKey: string;
  payloadHash: string;
  replacementRevision: number;
  reason: QuestMediaCleanup['reason'];
  asset: CommandOwnedStoredMediaAsset;
};

/**
 * The quest media clean-up journal (#6403 Part 12a): the tombstones of R2
 * objects a media write no longer needs, the row claim a clean-up worker
 * takes on one, and the two ownership checks it makes before a delete. The
 * MongoDB adapter sends the queries `QuestMediaCleanupService` sent before
 * the move. Every method that reaches the store rejects when the store
 * fails; none answers empty, false or null for a failure.
 */
export abstract class QuestMediaCleanupPort {
  /**
   * Installs the journal's indexes, the unique (`cleanup_key`,
   * `asset.object_key`) fence among them. A failure rejects; the service
   * keeps its readiness cache and its 503.
   */
  abstract ensureIndexes(): Promise<void>;

  /**
   * Journals one tombstone once: an insert-once upsert on (`cleanup_key`,
   * `asset.object_key`). A new row is `pending` with no attempt. A row
   * already there keeps every field the first journal stored (its hash,
   * reason, revision, asset and status); only its `updatedAt` moves.
   */
  abstract recordTombstone(
    tombstone: QuestMediaCleanupTombstone,
  ): Promise<void>;

  /** Whether any tombstone of `cleanupKey` is still `pending`. */
  abstract hasPendingTombstones(cleanupKey: string): Promise<boolean>;

  /**
   * Up to `limit` pending tombstones of `cleanupKey` whose `_id` is greater
   * than `afterId` (every one when it is undefined), in `_id` order, read
   * from the primary.
   */
  abstract pendingTombstones(
    cleanupKey: string,
    afterId: Types.ObjectId | undefined,
    limit: number,
  ): Promise<QuestMediaCleanupRow[]>;

  /**
   * Claims tombstone `id` for `workerToken` on the application clock `now`:
   * only a `pending` row whose lease and delete-confirm time are each absent
   * or not after `now`. The claim stores the token and `leaseUntil` and adds
   * one to `attempts`. Answers the claimed row as stored after the claim, or
   * null when the row was not due (two claimers of one due row: one wins).
   */
  abstract claimTombstone(
    id: Types.ObjectId,
    workerToken: string,
    now: Date,
    leaseUntil: Date,
  ): Promise<QuestMediaCleanupRow | null>;

  /**
   * Whether the media write command that owns `asset` (its owner key and
   * attempt token) still plans this exact object (object key and URL), read
   * from the primary.
   */
  abstract ownerCommandHolds(
    asset: Pick<
      CommandOwnedStoredMediaAsset,
      'owner_key' | 'owner_attempt_token' | 'object_key' | 'url'
    >,
  ): Promise<boolean>;

  /**
   * Whether any quest still references `url` in a banner field or a banner
   * asset's URL, read from the primary.
   */
  abstract questStillReferences(url: string): Promise<boolean>;

  /**
   * The first delete of a pre-commit failure is done: stores `doneAt` and
   * `confirmAfter`, and drops the token, lease and last error. Only the
   * pending row `id` still held by `workerToken` changes.
   */
  abstract markFirstDeleteDone(
    id: Types.ObjectId,
    workerToken: string,
    doneAt: Date,
    confirmAfter: Date,
  ): Promise<void>;

  /**
   * The object is gone: the row becomes `deleted` at `deletedAt`, and drops
   * the token, lease and last error. Only the pending row `id` still held by
   * `workerToken` changes.
   */
  abstract markTombstoneDeleted(
    id: Types.ObjectId,
    workerToken: string,
    deletedAt: Date,
  ): Promise<void>;

  /**
   * Gives the claim back: stores `lastError` and drops the token and lease.
   * Only the pending row `id` still held by `workerToken` changes.
   */
  abstract releaseTombstone(
    id: Types.ObjectId,
    workerToken: string,
    lastError: string,
  ): Promise<void>;

  /**
   * Up to `limit` pending tombstones whose lease and delete-confirm time are
   * each absent or not after the adapter's clock, in `_id` order, read from
   * the primary.
   */
  abstract dueTombstones(limit: number): Promise<QuestMediaCleanupRow[]>;
}
