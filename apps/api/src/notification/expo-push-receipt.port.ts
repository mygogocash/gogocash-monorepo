import type { Types } from 'mongoose';

import type { ExpoPushReceiptStatus } from './schemas/expo-push-receipt.schema';

/**
 * Expo ticket ids waiting for their delayed receipts, as a port of the
 * data-access layer (#6557 measurement). `ExpoReceiptReconcilerService`
 * records, claims and settles them. `MongoExpoPushReceiptAdapter` is the
 * MongoDB side, and every adapter runs `expo-push-receipt.port.contract.ts`.
 */
export type ExpoPushReceiptRow = {
  _id: Types.ObjectId;
  receipt_id: string;
  device_id: Types.ObjectId;
  status: ExpoPushReceiptStatus;
  attempts: number;
  available_at: Date;
  lease_token?: string;
  lease_expires_at?: Date;
  completed_at?: Date;
  error_class?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

export abstract class ExpoPushReceiptPort {
  /**
   * Builds the collection's indexes if they are missing (the unique receipt
   * id). Throws when it cannot, and the caller keeps native push off. A
   * no-op on a store whose schema a migration owns.
   */
  abstract ensureStorage(): Promise<void>;

  /**
   * Records each ticket as `pending`, due at `availableAt`, with no attempts.
   * A receipt id already stored keeps every field (the first write wins).
   * Unordered: one failing entry does not stop the others. A failure throws.
   */
  abstract recordPending(
    tickets: ReadonlyArray<{ receiptId: string; deviceId: Types.ObjectId }>,
    availableAt: Date,
  ): Promise<void>;

  /**
   * Row claim: takes ONE due row and marks it. Due is `pending` or `retryable`
   * with `available_at <= now`, or `leased` with `lease_expires_at <= now`. The
   * claim sets `status: 'leased'`, `lease_token: token`,
   * `lease_expires_at: now + leaseMs` and adds 1 to `attempts`. When several
   * rows are due the oldest `available_at` goes first. `now` is the caller's
   * clock. `null` when nothing is due. The row is the one after the claim.
   */
  abstract claimNext(
    token: string,
    now: Date,
    leaseMs: number,
  ): Promise<ExpoPushReceiptRow | null>;

  /**
   * Gives a claim back untouched: `retryable`, one attempt taken off, claim
   * fields cleared. Changes nothing when `token` is not the row's current
   * claim.
   */
  abstract release(id: Types.ObjectId, token: string): Promise<void>;

  /**
   * Hands a claimed row back for a later attempt: `retryable`, due at
   * `availableAt`, claim fields cleared. Changes nothing for a stale token.
   */
  abstract retryLater(
    id: Types.ObjectId,
    token: string,
    availableAt: Date,
    errorClass: string,
  ): Promise<void>;

  /**
   * Finishes a claimed row as `completed` or `quarantined`, stamps
   * `completedAt`, clears the claim fields. Changes nothing for a stale token.
   */
  abstract settle(
    id: Types.ObjectId,
    token: string,
    status: 'completed' | 'quarantined',
    completedAt: Date,
    errorClass?: string,
  ): Promise<void>;

  /** Deletes `completed` rows finished at or before `before`. `quarantined` rows stay. */
  abstract pruneCompleted(before: Date): Promise<void>;
}
