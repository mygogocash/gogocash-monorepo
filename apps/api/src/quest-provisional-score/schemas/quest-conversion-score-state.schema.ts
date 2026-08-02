import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type QuestConversionScoreStateDocument =
  HydratedDocument<QuestConversionScoreState>;

@Schema({
  timestamps: true,
  collection: 'quest_conversion_score_states',
  autoIndex: false,
  autoCreate: false,
})
export class QuestConversionScoreState {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Quest',
    required: true,
  })
  quest_id: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Conversion',
    required: true,
  })
  conversion_id: Types.ObjectId;

  @Prop({ type: String, required: true })
  canonical_provider_identity: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  user_id: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 1 })
  projection_version: number;

  @Prop({ type: String, required: true })
  status: string;

  @Prop({ type: String, required: true })
  classification: string;

  @Prop({ type: String, required: true })
  reason: string;

  @Prop({ type: Boolean, required: true })
  score_active: boolean;

  @Prop({ type: Number, required: true, min: 0 })
  frozen_score: number;

  @Prop({ type: String, required: true })
  fx_currency: string;

  @Prop({ type: Number, required: true, min: 0 })
  fx_rate_to_thb: number;

  @Prop({ type: String, required: true })
  fx_source: string;

  @Prop({ type: Date, required: true })
  fx_as_of: Date;

  @Prop({ type: Number, required: true, min: 0 })
  epoch: number;

  @Prop({ type: Number, required: true })
  merchant_id: number;

  @Prop({ type: String, required: true })
  source_payload_hash: string;

  @Prop({ type: String, required: false })
  score_input_hash?: string;

  @Prop({ type: Date, required: false })
  score_conversion_at?: Date;

  @Prop({ type: Date, required: true })
  last_observed_at: Date;

  @Prop({ type: Number, required: false, min: 1 })
  source_transition_version?: number;
}

export const QuestConversionScoreStateSchema = SchemaFactory.createForClass(
  QuestConversionScoreState,
);
QuestConversionScoreStateSchema.index(
  { quest_id: 1, projection_version: 1, conversion_id: 1 },
  { name: 'uniq_quest_conversion_score_state', unique: true },
);
QuestConversionScoreStateSchema.index(
  { quest_id: 1, projection_version: 1, user_id: 1, score_active: 1 },
  { name: 'quest_score_state_active_user' },
);
