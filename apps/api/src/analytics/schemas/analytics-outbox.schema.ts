import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type AnalyticsOutboxStatus =
  'pending' | 'leased' | 'retryable' | 'completed' | 'quarantined';

export type AnalyticsOutboxDocument = HydratedDocument<AnalyticsOutbox>;

/**
 * Durable outbox for money-authoritative PostHog events (conversion_recorded,
 * conversion_status_changed, withdraw_requested, cashback_withdraw_success,
 * withdraw_failed, points_granted). Mirrors `quest_outbox`'s dedup shape:
 * `(source_type, source_event_id)` is unique, so a retried enqueue from the
 * same commit is one row, not a duplicate PostHog event.
 *
 * `payload` must already be the PDPA-safe, projected shape the call site
 * builds for `AnalyticsService.capture()` (amount bands, not raw amounts;
 * no raw affiliate identifiers) — this collection is not a place to smuggle
 * in a raw money value "just this once".
 */
@Schema({
  timestamps: true,
  collection: 'analytics_outbox',
  autoIndex: false,
  autoCreate: false,
})
export class AnalyticsOutbox {
  @Prop({ type: String, required: true, immutable: true })
  source_type: string;

  @Prop({ type: String, required: true, immutable: true })
  source_event_id: string;

  @Prop({ type: String, required: true, immutable: true })
  event_name: string;

  @Prop({ type: String, required: true, immutable: true })
  distinct_id: string;

  @Prop({ type: MongooseSchema.Types.Mixed, required: true, immutable: true })
  payload: Record<string, unknown>;

  @Prop({ type: Date, required: true, immutable: true })
  occurred_at: Date;

  @Prop({
    type: String,
    required: true,
    default: 'pending',
    enum: ['pending', 'leased', 'retryable', 'completed', 'quarantined'],
  })
  status: AnalyticsOutboxStatus;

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

  @Prop({ type: String, required: false })
  last_error?: string;

  @Prop({ type: Date, required: false })
  delivered_at?: Date;

  /** Coarse failure bucket for dashboards — 'rate_limited' | 'server_error' | 'timeout' | 'client_error' | 'unknown'. */
  @Prop({ type: String, required: false })
  error_class?: string;
}

export const AnalyticsOutboxSchema =
  SchemaFactory.createForClass(AnalyticsOutbox);
AnalyticsOutboxSchema.index(
  { source_type: 1, source_event_id: 1 },
  { name: 'uniq_analytics_outbox_source_event', unique: true },
);
AnalyticsOutboxSchema.index(
  { status: 1, available_at: 1, lease_expires_at: 1, createdAt: 1 },
  { name: 'analytics_outbox_dispatch' },
);
AnalyticsOutboxSchema.index(
  { status: 1, delivered_at: 1 },
  { name: 'analytics_outbox_retention' },
);
