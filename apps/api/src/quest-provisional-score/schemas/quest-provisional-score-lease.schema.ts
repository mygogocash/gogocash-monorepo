import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type QuestProvisionalScoreLeaseDocument =
  HydratedDocument<QuestProvisionalScoreLease>;

@Schema({
  timestamps: true,
  collection: 'quest_provisional_score_leases',
  autoIndex: false,
  autoCreate: false,
})
export class QuestProvisionalScoreLease {
  @Prop({ type: String, required: true, immutable: true })
  lease_key: string;

  @Prop({ type: String, required: true })
  owner_token: string;

  @Prop({ type: Date, required: true })
  expires_at: Date;

  @Prop({ type: Date, required: false })
  last_completed_at?: Date;

  @Prop({ type: Date, required: false })
  point_scan_completed_at?: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  last_completed_id?: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  reconciliation_cursor_id?: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  reconciliation_high_water_id?: Types.ObjectId;

  @Prop({ type: Date, required: false })
  last_reconciliation_at?: Date;

  @Prop({ type: Date, required: false })
  backoff_until?: Date;

  @Prop({ type: Number, required: false, min: 0, default: 0 })
  backoff_attempts?: number;

  @Prop({ type: String, required: false, maxlength: 160 })
  last_error_code?: string;

  /**
   * How many fenced transactions checked this lease (#6358 Part 2 A4, the
   * quest score re-pull's write fence). The check raises it so that it
   * always changes the lease, a write a takeover conflicts with; the number
   * itself decides nothing. Absent until the first check, and only ever
   * written with SCHEDULER_LOCK_ENABLED=1.
   */
  @Prop({ type: Number, required: false, min: 0 })
  fenced_writes?: number;
}

export const QuestProvisionalScoreLeaseSchema = SchemaFactory.createForClass(
  QuestProvisionalScoreLease,
);
QuestProvisionalScoreLeaseSchema.index(
  { lease_key: 1 },
  { name: 'uniq_quest_provisional_score_lease', unique: true },
);
