import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type PosthogPersonDeletionStatus =
  'pending' | 'leased' | 'completed' | 'failed' | 'suppressed';

export type PosthogPersonDeletionVerification =
  'provider_completed' | 'no_person_found' | 'person_absent_events_unverified';

export type PosthogPersonDeletionDocument =
  HydratedDocument<PosthogPersonDeletion>;

export type PosthogVendorReceipt = {
  persons_found: number;
  persons_queued_for_deletion: number;
  events_queued_for_deletion: boolean;
};

const PosthogVendorReceiptSchema = new MongooseSchema<PosthogVendorReceipt>(
  {
    persons_found: { type: Number, required: true },
    persons_queued_for_deletion: { type: Number, required: true },
    events_queued_for_deletion: { type: Boolean, required: true },
  },
  { _id: false },
);

/**
 * D14 — durable work-ahead ledger for PostHog person deletion (PDPA/GDPR
 * erasure). One row per `distinct_id`, ever. The unique index below is a dedupe
 * guard and the tombstone that stops a replayed `enqueueDeletion` from
 * re-arming a row for an identifier we already asked the vendor to erase.
 *
 * A row's existence is what keeps an erased member out of analytics (#6645):
 * `ErasedMemberRegistry` holds every `distinct_id` here. The outbox consumer and
 * the profile sync read the row (one point read) for any id the in-memory set
 * does not hold; the direct capture and identify read memory only. Not covered
 * on the direct path: before the registry's first load on an instance, within 5
 * minutes of an erasure on another instance, and past the registry's 50,000
 * limit. If the erasure's own `enqueueDeletion` fails, no row exists and nothing
 * is guarded.
 *
 * A row reaches `suppressed` through the drain in one of three ways, and only
 * the first is a proof:
 * - `provider_completed`: every person UUID has event-deletion status rows made
 *   by our request, all `completed`. This is the only outcome that sets
 *   `verified_at`.
 * - `no_person_found` (NOT a proof of deletion): two looks at least 24 hours
 *   apart found no person for this id (the 24 hours count from the last
 *   answered request, read from the `requested:<ISO time>` marker on
 *   `vendor_job_id`, else `requested_at`), and every deletion request we sent
 *   was answered (`vendor_requests_sent` equals `vendor_answers_read`) with
 *   `persons_found` 0. Events that are not tied to a person are not checked.
 * - `person_absent_events_unverified` (NOT a proof): the same 24 hours passed
 *   and the person record is gone, but the event deletion cannot be checked
 *   without its UUID, or a request went unanswered, or the answer reported a
 *   person the lookup never returned.
 * A row with a stored UUID never closes this way: it polls the provider's
 * status rows (counted only from the first request less 60 seconds up to now
 * plus 60 seconds) and, if the provider never made one for some stored UUID,
 * repeats the request once a day, up to 5 answered requests in all; it never
 * repeats, and never counts as proven, while any row of a stored UUID is not
 * `completed`, whatever that row's time says.
 * The two non-proofs set `completed_at` and `verification` but no `verified_at`.
 * A `suppressed` row written before this change has no `verified_at` and no
 * `verification`: that is how an operator tells an unverified old row from a
 * verified one. A failing request is never marked `failed`: it keeps being
 * retried with `error_count` and `last_error` showing it. Nothing re-arms a
 * `failed` row yet (tracked in #6645).
 */
@Schema({
  timestamps: true,
  collection: 'posthog_person_deletions',
  autoIndex: false,
  autoCreate: false,
})
export class PosthogPersonDeletion {
  /** Opaque PostHog distinct id. Never a raw email/phone. */
  @Prop({ type: String, required: true, immutable: true })
  distinct_id: string;

  /** One-way HMAC(userId) — never the raw user id — for ops correlation only. */
  @Prop({ type: String, required: false, immutable: true })
  user_id_hash?: string;

  @Prop({
    type: String,
    required: true,
    default: 'pending',
    enum: ['pending', 'leased', 'completed', 'failed', 'suppressed'],
  })
  status: PosthogPersonDeletionStatus;

  @Prop({ type: Number, required: true, default: 0, min: 0 })
  attempts: number;

  @Prop({ type: Date, required: true, default: () => new Date() })
  available_at: Date;

  @Prop({ type: String, required: false })
  lease_token?: string;

  @Prop({ type: Date, required: false })
  lease_expires_at?: Date;

  @Prop({ type: Date, required: false })
  completed_at?: Date;

  @Prop({ type: String, required: false })
  last_error?: string;

  /**
   * `requested:<ISO time>`: the marker that the bulk_delete request was sent.
   * It is not a PostHog identifier.
   */
  @Prop({ type: String, required: false })
  vendor_job_id?: string;

  /**
   * The provider's person UUIDs found before the request, kept to poll the
   * event-deletion status. Removed again when the row is done.
   */
  @Prop({ type: [String], required: false, default: undefined })
  vendor_person_uuids?: string[];

  /**
   * When the first request was sent for a person we had found (or, for a row
   * the old code sent, the time on its `vendor_job_id`). Set once, never
   * overwritten. Only event-deletion status rows made at or after this time
   * (less a clock-skew margin) count: the provider keeps one status row per
   * person UUID, so an older completed row must not confirm this request.
   */
  @Prop({ type: Date, required: false })
  vendor_person_requested_at?: Date;

  /**
   * How many deletion requests we were about to send, written BEFORE each send
   * (what we are about to do is written before we do it). A legacy row has none.
   */
  @Prop({ type: Number, required: false, min: 0 })
  vendor_requests_sent?: number;

  /**
   * How many of those requests we read a valid answer to. Equal to
   * `vendor_requests_sent` only when every request we sent was answered.
   */
  @Prop({ type: Number, required: false, min: 0 })
  vendor_answers_read?: number;

  /** What the bulk_delete answer reported: numbers and a boolean only. */
  @Prop({ type: PosthogVendorReceiptSchema, required: false })
  vendor_receipt?: PosthogVendorReceipt;

  /**
   * Consecutive errors, reset by any successful provider call. A missing value
   * on an older row counts as 0.
   */
  @Prop({ type: Number, required: true, default: 0, min: 0 })
  error_count: number;

  /** When PostHog's answer proved the deletion: set for `provider_completed` only. */
  @Prop({ type: Date, required: false })
  verified_at?: Date;

  /** Why the row is done: see the class comment. */
  @Prop({
    type: String,
    required: false,
    enum: [
      'provider_completed',
      'no_person_found',
      'person_absent_events_unverified',
    ],
  })
  verification?: PosthogPersonDeletionVerification;

  /**
   * Immutable receipt of when the erasure was first requested — survives
   * every status transition, distinct from the mutable `updatedAt` timestamp
   * schema-level `timestamps: true` already provides.
   */
  @Prop({
    type: Date,
    required: true,
    immutable: true,
    default: () => new Date(),
  })
  requested_at: Date;
}

export const PosthogPersonDeletionSchema = SchemaFactory.createForClass(
  PosthogPersonDeletion,
);

PosthogPersonDeletionSchema.index(
  { distinct_id: 1 },
  { name: 'uniq_posthog_person_deletion_distinct_id', unique: true },
);
PosthogPersonDeletionSchema.index(
  { status: 1, available_at: 1, lease_expires_at: 1 },
  { name: 'posthog_person_deletion_dispatch' },
);
