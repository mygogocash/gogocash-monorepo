import type { Types } from 'mongoose';

/**
 * The Resend webhook port of the data-access layer (Neon move, #6400 Part 3).
 * It owns the webhook's inbox: one row per verified event, which is what makes
 * a replay idempotent, and the indexes the route builds before its first write.
 *
 * The two email ledgers the outcome is written to (`notificationdeliveries`
 * and `opsalertdeliveries`) and the member's address mark belong to the
 * notification, ops-alert and user modules. The service still reaches them
 * itself until those modules have a port; only the lookup index on them is
 * built here, because the webhook is what needs it.
 *
 * Every method is a query the service sent before the move, call for call.
 * None runs in a transaction, so none takes a token.
 */

/** The outcome a verified event had when it was recorded. */
export type ResendWebhookOutcome = 'notification' | 'ops_alert' | 'unmatched';

/** A recorded event as stored, read lean (no document methods). */
export type StoredResendWebhookEvent = {
  _id: Types.ObjectId;
  /** The `svix-id` header: the same each time Resend sends one event again. */
  webhook_id: string;
  event_type: string;
  /** Resend's `email_id`; absent when the event carried none. */
  provider_message_id?: string;
  occurred_at: Date;
  outcome: ResendWebhookOutcome;
  tag_event?: string;
  tag_category?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** An event to record. The store adds `createdAt` and `updatedAt`. */
export type NewResendWebhookEvent = Omit<
  StoredResendWebhookEvent,
  '_id' | 'createdAt' | 'updatedAt'
>;

export abstract class ResendWebhookPort {
  /**
   * Builds, once and safely again, what the route relies on: the inbox's
   * unique `webhook_id` index and its expiry index on `createdAt` (35 days),
   * and the sparse `provider_message_id` lookup on both email ledgers. A
   * failure throws, so the route answers 503 and Resend sends the event again.
   */
  abstract ensureStorage(): Promise<void>;

  /**
   * The recorded event with this `webhook_id`, or `null` when none. A store
   * failure throws, so a caller never mistakes it for "not seen".
   */
  abstract findByWebhookId(
    webhookId: string,
  ): Promise<StoredResendWebhookEvent | null>;

  /**
   * Records one event. Answers `created: false` when the `webhook_id` is
   * already recorded (the same event delivered twice at once: the other
   * request recorded it) and keeps the first row. A row the schema refuses
   * throws its validation error. Any other store failure throws.
   */
  abstract insertOnce(
    row: NewResendWebhookEvent,
  ): Promise<{ created: boolean }>;
}
