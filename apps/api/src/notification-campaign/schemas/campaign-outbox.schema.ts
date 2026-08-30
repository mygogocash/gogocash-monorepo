import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type CampaignOutboxStatus =
  'retryable' | 'leased' | 'completed' | 'quarantined';

export type CampaignOutboxDocument = HydratedDocument<CampaignOutbox>;

/**
 * ONE BATCH of one campaign's fan-out.
 *
 * A campaign is not a job; a batch is. There is no job queue in this repo (no
 * BullMQ, no Redis), so this follows `push_outbox` exactly — leased rows, an
 * `@Interval` drain, `attempts` incremented AT LEASE TIME so a dying process
 * cannot retry forever, exhausted rows `quarantined` for an operator rather than
 * deleted, and settled rows dropped after a retention window.
 *
 * WHY A CURSOR RATHER THAN A RECIPIENT LIST
 *
 * The row stores `cursor_after` — the last `_id` the previous batch claimed —
 * and the consumer re-runs the SAME audience query the dry-run preview uses,
 * sorted by `_id`, to fetch the next page. That means:
 *
 *  - Nothing enumerates the whole audience up front, so a campaign aimed at the
 *    entire user base does not materialise a giant document or a giant loop.
 *  - Exactly one batch exists at a time; the consumer chains the next one only
 *    after the current batch is claimed, so a cancellation lands within one
 *    batch instead of after a queue of pre-created jobs has drained.
 *  - The preview count and the fan-out share one query path, which is the gate
 *    Phase 6 checks before campaigns may be enabled at all.
 *
 * `send_token` pins the row to ONE send attempt. A row whose token no longer
 * matches the campaign is dead work and is settled without sending.
 */
@Schema({
  timestamps: true,
  collection: 'campaign_outbox',
  autoIndex: false,
  autoCreate: false,
})
export class CampaignOutbox {
  @Prop({ type: Types.ObjectId, required: true, immutable: true })
  campaign_id: Types.ObjectId;

  /** The send attempt this batch belongs to. */
  @Prop({ type: String, required: true, immutable: true })
  send_token: string;

  /** 1-based batch number within the attempt. Operational readability only. */
  @Prop({ type: Number, required: true, immutable: true, min: 1 })
  batch_number: number;

  /**
   * Exclusive lower bound: the last user `_id` the previous batch claimed, as a
   * hex string. Absent on the first batch of an attempt.
   */
  @Prop({ type: String, required: false, immutable: true })
  cursor_after?: string;

  /**
   * `${campaignId}:${sendToken}:${cursorAfter ?? 'start'}` — unique, so a
   * retried chain step, a replayed consumer, or two API replicas racing the same
   * batch produce ONE row rather than two fan-outs over the same page.
   */
  @Prop({ type: String, required: true, immutable: true })
  idempotency_key: string;

  @Prop({
    type: String,
    required: true,
    default: 'retryable',
    enum: ['retryable', 'leased', 'completed', 'quarantined'],
  })
  status: CampaignOutboxStatus;

  /** Incremented at LEASE time, never at completion. */
  @Prop({ type: Number, required: true, default: 0, min: 0 })
  attempts: number;

  @Prop({ type: String, required: false })
  lease_token?: string;

  @Prop({ type: Date, required: false })
  lease_expires_at?: Date;

  @Prop({ type: Date, required: true, default: () => new Date() })
  available_at: Date;

  @Prop({ type: Date, required: false })
  completed_at?: Date;

  /** Recipients this batch claimed and dispatched to. */
  @Prop({ type: Number, required: false, default: 0, min: 0 })
  dispatched: number;

  /** Coarse, non-secret outcome bucket: `campaign_cancelled`, `drained`, ... */
  @Prop({ type: String, required: false })
  error_class?: string;
}

export const CampaignOutboxSchema =
  SchemaFactory.createForClass(CampaignOutbox);

// LOAD-BEARING. Without it, two chained batch inserts for the same cursor both
// succeed and one page of the audience is notified twice.
CampaignOutboxSchema.index(
  { idempotency_key: 1 },
  { name: 'uniq_campaign_outbox_idempotency_key', unique: true },
);

CampaignOutboxSchema.index(
  { status: 1, available_at: 1, lease_expires_at: 1 },
  { name: 'campaign_outbox_dispatch' },
);

CampaignOutboxSchema.index(
  { campaign_id: 1, status: 1 },
  { name: 'campaign_outbox_by_campaign' },
);

CampaignOutboxSchema.index(
  { status: 1, completed_at: 1 },
  { name: 'campaign_outbox_retention' },
);
