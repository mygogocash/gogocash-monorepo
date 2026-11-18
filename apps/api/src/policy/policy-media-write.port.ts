import type { TransactionToken } from 'src/data-access/transaction.port';
import type { MediaFolder } from 'src/media/media-folders.config';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

/**
 * The policy media write command's port (#6462 Part 6).
 *
 * `PolicyMediaWriteService` reads a command by its request key before a new
 * write (the replay read), lists the commands whose lease ran out, reads the
 * command of one attempt after a failure (the owned read), journals a new
 * command before its first Put, and claims a command for compensation, after
 * an expired lease or after a failed attempt, through it.
 * `MongoPolicyMediaWriteAdapter` is the MongoDB side. The upload confirm, the
 * committing mark and the commit stay on the service until #6462 Part 7.
 *
 * The journal and both claims run inside a transaction and take
 * `tx: TransactionToken`. The reads run outside one today; each takes an
 * optional `tx`, and with one it reads inside that transaction.
 *
 * Rows are plain objects. Ids are the values the caller stored, passed
 * through unchanged. A missing row is `null` or an empty list, a claim that
 * matched nothing is `false`, and any store failure throws: none of them
 * stands in for a failure. The journal's taken request key throws
 * `DuplicateKeyError` and ends the run.
 */

export type PolicyMediaWriteStatus =
  'uploading' | 'committing' | 'compensating' | 'committed' | 'failed';

export type PolicyMediaWriteOperation =
  | 'brand-create'
  | 'brand-update'
  | 'offer-create'
  | 'offer-update'
  | 'category-update';

/**
 * A command as stored. A row an earlier version stored may lack fields, so
 * readers treat a plan defensively.
 */
export type PolicyMediaWriteCommandRow = {
  _id: unknown;
  request_key: string;
  payload_hash: string;
  owner_type: 'brand' | 'category' | 'offer';
  owner_id: unknown;
  operation: PolicyMediaWriteOperation;
  status: PolicyMediaWriteStatus;
  attempt_token: string;
  compensation_token?: string;
  lease_expires_at?: Date;
  attempts: number;
  planned_assets?: Array<{
    role?: string;
    folder?: string;
    asset?: unknown;
    upload_state?: string;
  }>;
  response?: Record<string, unknown>;
  last_error?: string;
};

/** An object a new command plans before its upload. */
export type PolicyMediaWritePlan = {
  role: string;
  folder: MediaFolder;
  asset: CommandOwnedStoredMediaAsset;
};

/**
 * A new command, written once before its first Put. It is stored as
 * `uploading`, on its first attempt, with every plan `planned`.
 */
export type PolicyMediaWriteJournalEntry = {
  request_key: string;
  payload_hash: string;
  owner_type: 'brand' | 'category' | 'offer';
  owner_id: unknown;
  operation: PolicyMediaWriteOperation;
  attempt_token: string;
  lease_expires_at: Date;
  planned_assets: PolicyMediaWritePlan[];
};

/**
 * What a compensation claim stores beside `status: 'compensating'`: the new
 * compensation token, its lease and the reason.
 */
export type PolicyMediaWriteCompensationClaim = {
  compensation_token: string;
  lease_expires_at: Date;
  last_error: string;
};

/** An expired command as the recovery listed it. */
export type PolicyMediaWriteRecoveryFence = Pick<
  PolicyMediaWriteCommandRow,
  | 'request_key'
  | 'payload_hash'
  | 'attempt_token'
  | 'status'
  | 'compensation_token'
>;

/** The statuses whose lease the recovery takes over once it runs out. */
export const RECOVERABLE_MEDIA_WRITE_STATUSES = [
  'uploading',
  'committing',
  'compensating',
] as const satisfies readonly PolicyMediaWriteStatus[];

/** The statuses a failed attempt may still claim for its compensation. */
export const FAILED_ATTEMPT_CLAIMABLE_STATUSES = [
  'uploading',
  'committing',
] as const satisfies readonly PolicyMediaWriteStatus[];

export abstract class PolicyMediaWritePort {
  /**
   * The command stored under this request key, read from the primary.
   * `null` when none is.
   */
  abstract commandFor(
    requestKey: string,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow | null>;

  /**
   * At most `limit` commands that are `uploading`, `committing` or
   * `compensating` and whose lease ran out at `now` (expires at or before
   * it) or that have none. No order.
   */
  abstract expiredCommands(
    now: Date,
    limit: number,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow[]>;

  /**
   * The command of this request, payload and attempt, whatever its status,
   * read from the primary. `null` when none is.
   */
  abstract attemptCommand(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    tx?: TransactionToken,
  ): Promise<PolicyMediaWriteCommandRow | null>;

  /**
   * Store a new command before its first Put: `uploading`, `attempts: 1`,
   * every plan `planned`. A command already stored under the request key
   * ends the run with `DuplicateKeyError`.
   */
  abstract journalUploading(
    entry: PolicyMediaWriteJournalEntry,
    tx: TransactionToken,
  ): Promise<void>;

  /**
   * Take an expired command for compensation: it becomes `compensating` with
   * the claim's token, lease and reason. It matches only while the command
   * still has the request, payload, attempt and status the recovery listed,
   * its lease is still out at `now`, and, for a `compensating` command, its
   * compensation token is still the listed one (or it still has none).
   * `false` when nothing matched.
   */
  abstract claimExpired(
    listed: PolicyMediaWriteRecoveryFence,
    now: Date,
    claim: PolicyMediaWriteCompensationClaim,
    tx: TransactionToken,
  ): Promise<boolean>;

  /**
   * Take a failed attempt's command for compensation: it becomes
   * `compensating` with the claim's token, lease and reason. It matches only
   * the command of this request, payload and attempt while it is still
   * `uploading` or `committing`. `false` when nothing matched.
   */
  abstract claimFailedAttempt(
    requestKey: string,
    payloadHash: string,
    attemptToken: string,
    claim: PolicyMediaWriteCompensationClaim,
    tx: TransactionToken,
  ): Promise<boolean>;
}
