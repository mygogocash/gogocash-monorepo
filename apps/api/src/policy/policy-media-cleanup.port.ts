import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The policy media cleanup journal's port (#6462 Part 4).
 *
 * `PolicyMediaCleanupService` journals a replaced or orphaned media object,
 * reads the pending journal rows, proves who owned an object, and holds or
 * frees a row through it. `MongoPolicyMediaCleanupAdapter` is the MongoDB
 * side. A caller that still owns a MongoDB session journals through
 * `PolicyMediaCleanupCallerSession`, not this port. The worker's claim,
 * finish and compensation writes are #6462 Part 5 and do not use it yet.
 *
 * A journal write runs inside a transaction or outside one, so it takes
 * `tx: TransactionToken | null` (`null` is the write outside one).
 * `quarantine` and `release` only run inside one and take `tx`. Reads run
 * outside any transaction.
 *
 * Rows are plain objects. Ids are the values the caller stored, passed
 * through unchanged. A missing row is `null` or an empty list, never an
 * empty answer stood in for a failure: any store failure throws.
 */

/**
 * The reasons the automatic cleanup worker may act on. `ambiguous-upload`
 * rows are left out: they wait for an operator to reconcile them.
 */
export const AUTOMATIC_CLEANUP_REASONS = [
  'precommit-failure',
  'replaced-after-commit',
  'retired-purge',
  'content-delete',
  'category-purge',
  'legacy-category-replaced',
  'offer-replaced',
] as const;

export type PolicyMediaCleanupReason =
  (typeof AUTOMATIC_CLEANUP_REASONS)[number] | 'ambiguous-upload';

/**
 * The media object a journal row names: an owned R2 object or a legacy URL.
 * Its `object_key` is part of the journal key. A row stored before this
 * shape may lack fields, so readers treat a stored asset defensively.
 */
export type PolicyMediaCleanupAsset = {
  provider: 'r2' | 'legacy-unverified';
  ownership: 'command-owned' | 'legacy-unverified';
  owner_key?: string;
  owner_attempt_token?: string;
  url: string;
  bucket?: string;
  object_key: string;
  sha256?: string;
  original_name?: string;
  content_type?: string;
};

/**
 * One journal row to write once. Its key is `request_key`, `payload_hash`,
 * `attempt_token`, `reason` and `asset.object_key`. A new row is pending
 * with no attempts; a category owner's row also carries `category_id`.
 */
export type PolicyMediaCleanupJournalEntry = {
  owner_type: 'brand' | 'category' | 'offer';
  owner_id: unknown;
  request_key: string;
  payload_hash: string;
  attempt_token: string;
  reason: PolicyMediaCleanupReason;
  asset: PolicyMediaCleanupAsset;
  reconciliation_required: boolean;
  /** Stored only on a new row, and only when given. */
  last_error?: string;
};

/** A journal row as stored. */
export type PolicyMediaCleanupRow = {
  _id: unknown;
  category_id?: unknown;
  owner_type?: 'brand' | 'category' | 'offer';
  owner_id?: unknown;
  request_key: string;
  payload_hash: string;
  attempt_token: string;
  reason: PolicyMediaCleanupReason;
  asset: PolicyMediaCleanupAsset;
  status: 'pending' | 'deleted';
  attempts: number;
  reconciliation_required?: boolean;
  worker_token?: string;
  lease_expires_at?: Date;
  last_error?: string;
  deleted_at?: Date;
};

/**
 * The row as the worker read it. `quarantine` and `release` change it only
 * while it is still pending with this exact id, key and asset.
 */
export type PolicyMediaCleanupFence = {
  _id: unknown;
  request_key: string;
  payload_hash: unknown;
  attempt_token: string;
  reason: string;
  asset?: { object_key?: unknown; url?: unknown; sha256?: unknown };
};

/**
 * The owned object a cleanup must prove before it deletes. `abandoned`
 * accepts an owner command that is compensating or failed (a
 * `precommit-failure` cleanup); `committed` accepts only a committed one.
 */
export type PolicyMediaCleanupOwnerProof = {
  owner: 'abandoned' | 'committed';
  owner_key: string;
  owner_attempt_token: string;
  object_key: string;
  url: string;
  sha256?: string;
};

export abstract class PolicyMediaCleanupPort {
  /**
   * Insert the row if no row has its key, and answer the stored row. A row
   * already there comes back unchanged: nothing in `entry` overwrites it.
   * `null` only when the store answers no row.
   */
  abstract journalOnce(
    entry: PolicyMediaCleanupJournalEntry,
    tx: TransactionToken | null,
  ): Promise<PolicyMediaCleanupRow | null>;

  /**
   * The pending rows of one request with an automatic reason that no
   * operator holds (`reconciliation_required` is not `true`). No order.
   */
  abstract pendingForRequest(
    requestKey: string,
  ): Promise<PolicyMediaCleanupRow[]>;

  /** As `pendingForRequest`, across every request, at most `limit` rows. */
  abstract pendingBatch(limit: number): Promise<PolicyMediaCleanupRow[]>;

  /** Whether a policy lifecycle command in the proof's state planned this exact object. */
  abstract lifecycleCommandOwns(
    proof: PolicyMediaCleanupOwnerProof,
  ): Promise<boolean>;

  /** Whether a media write command in the proof's state planned this exact object. */
  abstract mediaWriteCommandOwns(
    proof: PolicyMediaCleanupOwnerProof,
  ): Promise<boolean>;

  /**
   * Hold the row for an operator: set `reconciliation_required` and
   * `last_error`, count the attempt, and drop the worker's token and lease.
   * `false` when the fence matches no row.
   */
  abstract quarantine(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * Free the row for a later retry: set `last_error`, count the attempt, and
   * drop the worker's token and lease. `false` when the fence matches no row.
   */
  abstract release(
    row: PolicyMediaCleanupFence,
    lastError: string,
    tx: TransactionToken,
  ): Promise<boolean>;
}
