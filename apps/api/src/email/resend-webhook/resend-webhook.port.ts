import type { Types } from 'mongoose';

import type { UndeliverableAddressMark } from '../email-undeliverable';
import type { RESEND_OUTCOME_FIELDS } from './resend-webhook-event';

/**
 * The Resend webhook port of the data-access layer (Neon move, #6400 Part 3).
 * It owns the webhook's inbox: one row per verified event, which is what makes
 * a replay idempotent, and the indexes the route builds before its first write.
 *
 * Since Part 25a it also writes the outcome to the two email ledgers
 * (`notificationdeliveries` and `opsalertdeliveries`) and reads the member
 * ledger row an address mark needs. Those ledgers belong to the notification
 * and ops-alert modules; by the founder decision of 18 Nov 2026 (#6402
 * question 2, option A) the webhook reaches them through its own adapter,
 * call for call.
 *
 * Since Part 25b it also reads the member's address and writes the
 * undeliverable mark on it (`users`), by the same founder decision: the user
 * module owns those records, and the webhook reaches them through its own
 * adapter. The decision whether to mark (the recipient's fingerprint, the
 * stored form of the address) stays in `markEmailUndeliverable`; the port
 * only reads and writes.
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

/** The `provider_outcome` time an event type sets, for example `bounced_at`. */
export type ResendOutcomeField =
  (typeof RESEND_OUTCOME_FIELDS)[keyof typeof RESEND_OUTCOME_FIELDS];

/**
 * One delivery event's outcome, as a ledger row keeps it: the time of the
 * outcome, and the plain-word details the event carried. A detail that is
 * absent or empty is not written.
 */
export type ResendLedgerOutcome = {
  readonly field: ResendOutcomeField;
  /** The event's time. The caller's, never the store's clock. */
  readonly at: Date;
  readonly bounceType?: string;
  readonly bounceSubType?: string;
  readonly failedReason?: string;
  readonly suppressedType?: string;
};

/**
 * `'matched'` when an email row with the message id was found (whether or not
 * the write changed it), `'unmatched'` when none was.
 */
export type ResendLedgerWrite = 'matched' | 'unmatched';

/**
 * The member ledger row an address mark reads, lean: the store's `_id` and
 * only these three fields, each of which a legacy row may lack.
 */
export type ResendMemberSend = {
  _id: Types.ObjectId;
  user_id?: Types.ObjectId;
  sent_at?: Date;
  createdAt?: Date;
};

/**
 * The member an address mark reads, lean: the store's `_id` and only the
 * `email` field, which a member may lack. The address is read as stored, of
 * whatever type, and never logged.
 */
export type ResendMemberAddress = {
  _id: Types.ObjectId;
  email?: unknown;
};

/** `'marked'` when the mark was written, `'unchanged'` when it was not. */
export type ResendAddressMarkWrite = 'marked' | 'unchanged';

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

  /**
   * Writes an outcome to one row of the member ledger whose
   * `provider_message_id` is the given id and whose `channel` is `'email'`
   * (when several match, the store picks one; no order is promised).
   * The outcome's time is kept as the earliest seen (`$min`), so a repeat, or
   * a later event of the same type, changes no time; each detail given is
   * set. The store stamps `updatedAt` on the matched row. Never creates a
   * row: no matching row answers `'unmatched'`. A store failure throws, and
   * is never answered as `'unmatched'`.
   */
  abstract recordMemberOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite>;

  /**
   * The same write, with the same answers and failures, on the ops-alert
   * ledger. The member ledger is not touched.
   */
  abstract recordOpsAlertOutcome(
    providerMessageId: string,
    outcome: ResendLedgerOutcome,
  ): Promise<ResendLedgerWrite>;

  /**
   * The member ledger's `'email'` row with this `provider_message_id`, as a
   * plain row holding only `_id`, `user_id`, `sent_at` and `createdAt`, or
   * `null` when none. A store failure throws, and is never answered as
   * `null`.
   */
  abstract findMemberSend(
    providerMessageId: string,
  ): Promise<ResendMemberSend | null>;

  /**
   * The member with this id, as a plain row holding only `_id` and `email`,
   * or `null` when no member has the id. A store failure throws, and is
   * never answered as `null`.
   */
  abstract findMemberAddress(
    userId: Types.ObjectId,
  ): Promise<ResendMemberAddress | null>;

  /**
   * Marks the member's address undeliverable in one compare-and-set: it sets
   * `email_undeliverable_at`, `email_undeliverable_reason` and
   * `email_undeliverable_fingerprint` on the member with `mark.userId`, only
   * while all of these hold:
   * - the member's `email` is exactly `mark.email`, the address the caller
   *   read, so a change that lands meanwhile wins;
   * - the stored fingerprint is not `mark.fingerprint`, so an address already
   *   marked keeps its first time and reason (a mark naming another address
   *   is replaced);
   * - with a send time, the address was never cleared or was cleared before
   *   it (`email_undeliverable_cleared_at` absent, null or earlier); with no
   *   send time, it was never cleared.
   * The store stamps `updatedAt` on a written member. Answers `'marked'` when
   * the mark was written, `'unchanged'` when nothing matched; never creates a
   * member. A store failure throws, and is never answered as `'unchanged'`.
   */
  abstract markMemberAddressUndeliverable(
    mark: UndeliverableAddressMark,
  ): Promise<ResendAddressMarkWrite>;
}
