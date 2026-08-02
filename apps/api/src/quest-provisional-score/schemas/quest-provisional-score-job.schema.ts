import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type QuestProvisionalScoreJobDocument =
  HydratedDocument<QuestProvisionalScoreJob>;

@Schema({
  timestamps: true,
  collection: 'quest_provisional_score_jobs',
  autoIndex: false,
  autoCreate: false,
})
export class QuestProvisionalScoreJob {
  @Prop({ type: String, required: true, immutable: true })
  job_key: string;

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
  source_payload_hash: string;

  @Prop({ type: Date, required: true, immutable: true })
  observed_at: Date;

  @Prop({ type: Boolean, required: true, immutable: true, default: false })
  source_authoritative: boolean;

  @Prop({ type: Number, required: false, immutable: true, min: 1 })
  source_transition_version?: number;

  @Prop({
    type: String,
    required: true,
    default: 'pending',
    enum: [
      'pending',
      'leased',
      'retryable',
      'completed',
      'quarantined',
      'superseded',
    ],
  })
  status: string;

  @Prop({ type: Number, required: true, default: 0, min: 0 })
  attempts: number;

  @Prop({ type: String, required: false })
  lease_token?: string;

  @Prop({ type: Date, required: false })
  lease_expires_at?: Date;

  @Prop({ type: Date, required: false })
  available_at?: Date;

  @Prop({ type: Date, required: false })
  completed_at?: Date;

  @Prop({ type: String, required: false, maxlength: 160 })
  last_error_code?: string;
}

export const QuestProvisionalScoreJobSchema = SchemaFactory.createForClass(
  QuestProvisionalScoreJob,
);
QuestProvisionalScoreJobSchema.index(
  { job_key: 1 },
  { name: 'uniq_quest_provisional_score_job', unique: true },
);
QuestProvisionalScoreJobSchema.index(
  { status: 1, available_at: 1, lease_expires_at: 1, createdAt: 1 },
  { name: 'quest_provisional_score_job_dispatch' },
);
