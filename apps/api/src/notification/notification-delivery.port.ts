import type { Types } from 'mongoose';

import type { EmailProviderErrorKind } from '../email/email-delivery-error';
import type { EmailUndeliverableReason } from '../email/email-undeliverable';
import type { NotificationEventVars } from './notification-event.catalog';

/**
 * The per-occurrence delivery ledger, as a port of the data-access layer
 * (#6557 measurement). It is the idempotency fence for every channel: the
 * first insert of an `idempotency_key` wins. `NotificationService` writes it
 * and `NotificationActivityService` reads it. `MongoNotificationDeliveryAdapter`
 * is the MongoDB side, and every adapter runs
 * `notification-delivery.port.contract.ts`.
 */
export type NotificationDeliveryRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  event_key: string;
  channel: string;
  idempotency_key: string;
  status: 'claimed' | 'sent' | 'failed' | 'skipped';
  skip_reason?: 'undeliverable';
  undeliverable_reason?: EmailUndeliverableReason;
  provider_message_id?: string;
  sent_at?: Date;
  provider_error_kind?: EmailProviderErrorKind;
  vars?: NotificationEventVars;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A row to add. The first write of a key; `status` defaults to `claimed` when left out. */
export type NotificationDeliveryInsert = {
  user_id: Types.ObjectId;
  event_key: string;
  channel: string;
  idempotency_key: string;
  status?: 'claimed' | 'sent' | 'failed' | 'skipped';
  sent_at?: Date;
  vars?: NotificationEventVars;
  skip_reason?: 'undeliverable';
  undeliverable_reason?: EmailUndeliverableReason;
};

/** The fields a settle writes. Only the fields given are set. */
export type NotificationDeliverySettle = {
  status: 'sent' | 'failed';
  sent_at?: Date;
  provider_message_id?: string;
  provider_error_kind?: EmailProviderErrorKind;
};

export abstract class NotificationDeliveryPort {
  /**
   * Adds one row. A row with the same `idempotency_key` already stored (the
   * key is unique) is `'duplicate'` and changes nothing: that is how a retried
   * occurrence learns it was handled. Any other failure throws. This is
   * never called inside a transaction.
   */
  abstract insert(
    row: NotificationDeliveryInsert,
  ): Promise<'inserted' | 'duplicate'>;

  /**
   * Sets the settle fields on the row with this key. Changes nothing when no
   * row has it. It does not guard the old status.
   */
  abstract settleByKey(
    idempotencyKey: string,
    settle: NotificationDeliverySettle,
  ): Promise<void>;

  /**
   * How many of a member's rows on `channel` are visible: every status except
   * `failed`.
   */
  abstract countVisible(
    userId: Types.ObjectId,
    channel: string,
  ): Promise<number>;

  /**
   * One page of those rows, newest first by `createdAt`. `skip` and `limit`
   * are the caller's numbers.
   */
  abstract listVisible(
    userId: Types.ObjectId,
    channel: string,
    skip: number,
    limit: number,
  ): Promise<NotificationDeliveryRow[]>;
}
