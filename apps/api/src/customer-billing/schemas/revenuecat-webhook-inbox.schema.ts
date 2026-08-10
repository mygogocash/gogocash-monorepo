import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type RevenueCatWebhookInboxDocument =
  HydratedDocument<RevenueCatWebhookInbox>;

@Schema({
  autoIndex: false,
  collection: 'revenuecat_webhook_inbox',
  timestamps: true,
})
export class RevenueCatWebhookInbox {
  @Prop({ type: String, required: true, immutable: true, trim: true })
  event_id: string;

  @Prop({ type: String, required: true, immutable: true, trim: true })
  event_type: string;

  @Prop({
    type: String,
    required: true,
    immutable: true,
    lowercase: true,
    match: /^[a-f0-9]{64}$/,
  })
  body_sha256: string;

  @Prop({
    type: String,
    required: true,
    enum: ['received', 'processing', 'processed', 'unmatched', 'failed'],
    default: 'received',
  })
  status: 'received' | 'processing' | 'processed' | 'unmatched' | 'failed';

  @Prop({ type: Date, required: false })
  processing_started_at?: Date;

  @Prop({ type: Date, required: false })
  processing_expires_at?: Date;

  @Prop({
    type: String,
    required: false,
    lowercase: true,
    match:
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  })
  processing_lease_id?: string;

  @Prop({ type: Date, required: false })
  processed_at?: Date;

  @Prop({ type: String, required: false, trim: true, maxlength: 64 })
  failure_code?: string;
}

export const RevenueCatWebhookInboxSchema = SchemaFactory.createForClass(
  RevenueCatWebhookInbox,
);
RevenueCatWebhookInboxSchema.index(
  { event_id: 1 },
  { name: 'uniq_revenuecat_webhook_event_id', unique: true },
);
