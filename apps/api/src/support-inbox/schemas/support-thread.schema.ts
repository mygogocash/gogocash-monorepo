import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const SUPPORT_CHANNELS = ['line_oa', 'messenger'] as const;
export type SupportChannel = (typeof SUPPORT_CHANNELS)[number];

export const SUPPORT_THREAD_STATUSES = [
  'open',
  'awaiting_draft',
  'draft_ready',
  'waiting_customer',
  'closed',
] as const;
export type SupportThreadStatus = (typeof SUPPORT_THREAD_STATUSES)[number];

export type SupportThreadDocument = HydratedDocument<SupportThread>;

@Schema({ collection: 'support_threads', timestamps: true, autoIndex: false })
export class SupportThread {
  @Prop({ type: String, required: true, enum: SUPPORT_CHANNELS })
  channel: SupportChannel;

  @Prop({ type: String, required: true })
  channel_user_id: string;

  @Prop({ type: Types.ObjectId, required: false, default: null })
  gogocash_user_id: Types.ObjectId | null;

  @Prop({ type: String, required: false, default: null })
  linked_how: string | null;

  @Prop({
    type: String,
    required: true,
    enum: SUPPORT_THREAD_STATUSES,
    default: 'open',
  })
  status: SupportThreadStatus;

  @Prop({ type: Date, required: true })
  last_inbound_at: Date;

  @Prop({ type: Date, required: false, default: null })
  messaging_window_ends_at: Date | null;
}

export const SupportThreadSchema = SchemaFactory.createForClass(SupportThread);
SupportThreadSchema.index({ channel: 1, channel_user_id: 1 }, { unique: true });
SupportThreadSchema.index({ last_inbound_at: -1 });
SupportThreadSchema.index({ gogocash_user_id: 1 });
