import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type PosthogPersonDeletionStatus =
  'pending' | 'leased' | 'completed' | 'failed' | 'suppressed';

export type PosthogPersonDeletionDocument =
  HydratedDocument<PosthogPersonDeletion>;

/**
 * D14 — durable work-ahead ledger for PostHog person deletion (PDPA/GDPR
 * erasure). One row per `distinct_id`, ever. The unique index below is not
 * just a dedupe guard: it is the suppression tombstone that stops a replayed
 * `enqueueDeletion` (or a delayed analytics-outbox delivery, see PH-1.4) from
 * ever re-creating a PostHog person profile for an identifier we already
 * asked the vendor to erase.
 *
 * `distinct_id` is the opaque PostHog identifier only (today: the Mongo user
 * id as a string, matching `PersonProfileSyncService`'s `distinctId`). The
 * raw user id is never stored a second time in the clear beyond that —
 * `user_id_hash` carries a one-way HMAC for support/ops lookups instead.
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

  /** Vendor-side reference for the async bulk_delete / deletion_status poll. */
  @Prop({ type: String, required: false })
  vendor_job_id?: string;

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
