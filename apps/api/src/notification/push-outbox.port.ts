import type { Types } from 'mongoose';

import type { PushOutboxStatus } from './schemas/push-outbox.schema';

/**
 * The deferred half of push retry, as a port of the data-access layer
 * (#6557 measurement). `PushDispatcherService` queues rows,
 * `PushOutboxConsumerService` claims and settles them. `MongoPushOutboxAdapter`
 * is the MongoDB side, and every adapter runs `push-outbox.port.contract.ts`.
 */
export type PushOutboxRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  device_id: Types.ObjectId;
  transport: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  locale: string;
  status: PushOutboxStatus;
  attempts: number;
  lease_token?: string;
  lease_expires_at?: Date;
  available_at: Date;
  completed_at?: Date;
  error_class?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A row to queue: always a first, retryable attempt. */
export type PushOutboxInsert = {
  user_id: Types.ObjectId;
  device_id: Types.ObjectId;
  transport: string;
  idempotency_key: string;
  payload: Record<string, unknown>;
  locale: string;
  status: 'retryable';
  attempts: number;
  available_at: Date;
  error_class?: string;
};

export abstract class PushOutboxPort {
  /**
   * Queues one row. A row with the same `idempotency_key` already stored is
   * `'duplicate'` and changes nothing. Any other failure throws.
   */
  abstract insertRetry(
    row: PushOutboxInsert,
  ): Promise<'inserted' | 'duplicate'>;

  /**
   * Row claim: takes ONE due row and marks it. Due is `retryable` with
   * `available_at <= now`, or `leased` with `lease_expires_at <= now` (the
   * holder died). The claim sets `status: 'leased'`, `lease_token: token`,
   * `lease_expires_at: now + leaseMs` and adds 1 to `attempts`. When several
   * rows are due the oldest `available_at` goes first. `now` is the caller's
   * clock, not the database's. `null` when nothing is due. The row is the one
   * after the claim.
   */
  abstract claimNext(
    token: string,
    now: Date,
    leaseMs: number,
  ): Promise<PushOutboxRow | null>;

  /**
   * Hands a claimed row back for a later attempt: `retryable`, due at
   * `availableAt`, claim fields cleared. Changes nothing when `token` is not
   * the row's current claim.
   */
  abstract retryLater(
    id: Types.ObjectId,
    token: string,
    availableAt: Date,
    errorClass?: string,
  ): Promise<void>;

  /**
   * Finishes a claimed row as `completed` or `quarantined`, stamps
   * `completedAt`, clears the claim fields. Changes nothing when `token` is
   * not the row's current claim.
   */
  abstract settle(
    id: Types.ObjectId,
    token: string,
    status: 'completed' | 'quarantined',
    completedAt: Date,
    errorClass?: string,
  ): Promise<void>;

  /**
   * Completes every `retryable` or `leased` row of these devices as
   * `device_pruned`, whatever its claim, so a claim holder's later `settle`
   * matches nothing.
   */
  abstract completeForDevices(
    deviceIds: readonly Types.ObjectId[],
    completedAt: Date,
  ): Promise<void>;

  /** Deletes `completed` rows finished at or before `before`. `quarantined` rows stay. */
  abstract pruneCompleted(before: Date): Promise<void>;

  /**
   * Builds the collection's indexes if they are missing (the unique
   * idempotency key). Throws when it cannot. A no-op on a store whose schema
   * a migration owns.
   */
  abstract ensureStorage(): Promise<void>;
}
