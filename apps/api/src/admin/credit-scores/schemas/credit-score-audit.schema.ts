import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type CreditScoreAuditDocument = HydratedDocument<CreditScoreAudit>;

@Schema({ timestamps: true })
export class CreditScoreAudit {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    required: true,
    ref: 'User',
    index: true,
  })
  user_id: Types.ObjectId;

  @Prop({ required: true, type: Number })
  previous_score: number;

  @Prop({ required: true, type: Number })
  new_score: number;

  @Prop({ required: true })
  previous_tier: string;

  @Prop({ required: true })
  new_tier: string;

  @Prop({ required: true })
  change_type: string; // calculated | manual_override

  @Prop({ required: true })
  reason: string;

  @Prop({ type: String, required: false, default: null })
  admin_id: string;

  /**
   * #4070: the acting admin's name and role when the row was written, so the
   * Audit can show "name · Role". Rows written earlier, and automatic
   * recomputes, carry null.
   */
  @Prop({ type: String, required: false, default: null })
  admin_label: string | null;

  @Prop({ type: String, required: false, default: null })
  admin_role: string | null;

  @Prop({ type: Object, default: {} })
  score_breakdown: Record<string, any>;
}

export const CreditScoreAuditSchema =
  SchemaFactory.createForClass(CreditScoreAudit);
