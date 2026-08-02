import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type QuestUserScoreProjectionDocument =
  HydratedDocument<QuestUserScoreProjection>;

@Schema({
  timestamps: true,
  collection: 'quest_user_score_projections',
  autoIndex: false,
  autoCreate: false,
})
export class QuestUserScoreProjection {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Quest',
    required: true,
  })
  quest_id: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  user_id: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 1 })
  projection_version: number;

  @Prop({ type: Number, required: true, min: 0 })
  conversion_points: number;

  @Prop({ type: Number, required: true, min: 0 })
  merchant_bonus_points: number;

  @Prop({ type: Number, required: true, min: 0 })
  threshold_bonus_points: number;

  @Prop({ type: Number, required: true, min: 0 })
  referral_points: number;

  @Prop({ type: Number, required: true, min: 0 })
  social_points: number;

  @Prop({ type: Number, required: true, min: 0 })
  score: number;

  @Prop({ type: [Number], required: true, default: [] })
  active_merchant_ids: number[];

  @Prop({ type: String, required: true })
  source_high_water: string;

  @Prop({ type: String, required: true })
  point_source_high_water: string;

  @Prop({ type: Date, required: true })
  projected_at: Date;
}

export const QuestUserScoreProjectionSchema = SchemaFactory.createForClass(
  QuestUserScoreProjection,
);
QuestUserScoreProjectionSchema.index(
  { quest_id: 1, projection_version: 1, user_id: 1 },
  { name: 'uniq_quest_user_score_projection', unique: true },
);
QuestUserScoreProjectionSchema.index(
  { quest_id: 1, projection_version: 1, score: -1, user_id: 1 },
  { name: 'quest_user_score_rank' },
);
