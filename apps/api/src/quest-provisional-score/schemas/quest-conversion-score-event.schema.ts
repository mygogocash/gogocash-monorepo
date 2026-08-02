import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type QuestConversionScoreEventDocument =
  HydratedDocument<QuestConversionScoreEvent>;

@Schema({
  timestamps: true,
  collection: 'quest_conversion_score_events',
  autoIndex: false,
  autoCreate: false,
})
export class QuestConversionScoreEvent {
  @Prop({ type: String, required: true, immutable: true })
  event_key: string;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Quest',
    required: true,
    immutable: true,
  })
  quest_id: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Conversion',
    required: true,
    immutable: true,
  })
  conversion_id: Types.ObjectId;

  @Prop({ type: String, required: true, immutable: true })
  canonical_provider_identity: string;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'User',
    required: true,
    immutable: true,
  })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true, immutable: true })
  status: string;

  @Prop({ type: String, required: true, immutable: true })
  classification: string;

  @Prop({ type: String, required: true, immutable: true })
  reason: string;

  @Prop({ type: Number, required: true, immutable: true, min: 0 })
  frozen_score: number;

  @Prop({ type: Number, required: true, immutable: true })
  delta: number;

  @Prop({ type: Number, required: true, immutable: true, min: 0 })
  epoch: number;

  @Prop({ type: String, required: true, immutable: true })
  fx_currency: string;

  @Prop({ type: Number, required: true, immutable: true, min: 0 })
  fx_rate_to_thb: number;

  @Prop({ type: String, required: true, immutable: true })
  fx_source: string;

  @Prop({ type: Date, required: true, immutable: true })
  fx_as_of: Date;

  @Prop({ type: String, required: true, immutable: true })
  source_payload_hash: string;

  @Prop({ type: String, required: true, immutable: true })
  score_input_hash: string;

  @Prop({ type: Date, required: true, immutable: true })
  score_conversion_at: Date;

  @Prop({ type: Date, required: true, immutable: true })
  observed_at: Date;

  @Prop({ type: Number, required: true, immutable: true, min: 1 })
  projection_version: number;

  @Prop({ type: String, immutable: true })
  event_kind?: string;

  @Prop({ type: Number, immutable: true, min: 1 })
  replay_generation?: number;
}

export const QuestConversionScoreEventSchema = SchemaFactory.createForClass(
  QuestConversionScoreEvent,
);
QuestConversionScoreEventSchema.index(
  { event_key: 1 },
  { name: 'uniq_quest_conversion_score_event', unique: true },
);
QuestConversionScoreEventSchema.index(
  { quest_id: 1, projection_version: 1, user_id: 1, observed_at: 1 },
  { name: 'quest_score_event_user_timeline' },
);
