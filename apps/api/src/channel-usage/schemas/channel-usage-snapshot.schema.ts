import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export const CHANNEL_USAGE_PROVIDERS = ['line_oa'] as const;
export type ChannelUsageProvider = (typeof CHANNEL_USAGE_PROVIDERS)[number];

export const LINE_QUOTA_TYPES = ['none', 'limited'] as const;

export type ChannelUsageSnapshotDocument =
  HydratedDocument<ChannelUsageSnapshot>;

/**
 * One row per provider per Asia/Bangkok calendar day: the provider's own
 * usage counters as read that day. Metadata only — never a token or a
 * message. New collection (expand-only); indexes are created lazily once per
 * process by `ChannelUsageSnapshotService`, hence `autoIndex: false`.
 */
@Schema({
  collection: 'channel_usage_snapshots',
  timestamps: false,
  autoIndex: false,
})
export class ChannelUsageSnapshot {
  @Prop({ type: String, required: true, enum: CHANNEL_USAGE_PROVIDERS })
  provider: ChannelUsageProvider;

  /** `YYYY-MM-DD` in Asia/Bangkok. */
  @Prop({ type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ })
  date: string;

  @Prop({ type: String, required: true, enum: LINE_QUOTA_TYPES })
  quota_type: (typeof LINE_QUOTA_TYPES)[number];

  /** The provider's target limit for the month; null when none is set. */
  @Prop({ type: Number, required: false, default: null, min: 0 })
  quota_value: number | null;

  /** Messages the provider says were sent this month, as of `fetched_at`. */
  @Prop({ type: Number, required: true, min: 0 })
  total_usage: number;

  @Prop({ type: Date, required: true })
  fetched_at: Date;
}

export const ChannelUsageSnapshotSchema =
  SchemaFactory.createForClass(ChannelUsageSnapshot);
ChannelUsageSnapshotSchema.index(
  { provider: 1, date: 1 },
  { name: 'uniq_channel_usage_provider_date', unique: true },
);
