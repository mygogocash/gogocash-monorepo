import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { SUPPORT_CHANNELS, type SupportChannel } from './support-thread.schema';

export const SUPPORT_DIRECTIONS = ['inbound', 'outbound'] as const;
export type SupportDirection = (typeof SUPPORT_DIRECTIONS)[number];

export type SupportMessageDocument = HydratedDocument<SupportMessage>;

@Schema({ collection: 'support_messages', timestamps: true, autoIndex: false })
export class SupportMessage {
  @Prop({ type: Types.ObjectId, required: true })
  thread_id: Types.ObjectId;

  @Prop({ type: String, required: true, enum: SUPPORT_CHANNELS })
  channel: SupportChannel;

  @Prop({ type: String, required: true })
  provider_message_id: string;

  @Prop({ type: String, required: true, enum: SUPPORT_DIRECTIONS })
  direction: SupportDirection;

  @Prop({ type: String, required: true })
  body: string;

  @Prop({ type: String, required: false, default: null })
  sent_by_admin_id: string | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const SupportMessageSchema =
  SchemaFactory.createForClass(SupportMessage);
SupportMessageSchema.index(
  { channel: 1, provider_message_id: 1 },
  { unique: true },
);
SupportMessageSchema.index({ thread_id: 1, createdAt: 1 });
