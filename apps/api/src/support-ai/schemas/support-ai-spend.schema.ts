import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const SUPPORT_AI_SPEND_COLLECTION = 'support_ai_spend';

/** The inbox AI's spend in one Bangkok month, in micro-dollars. */
@Schema({ collection: SUPPORT_AI_SPEND_COLLECTION, versionKey: false })
export class SupportAiSpend {
  /** `YYYY-MM`, Bangkok. */
  @Prop({ required: true })
  month: string;

  @Prop({ required: true, min: 0 })
  cost_micros: number;
}

export const SupportAiSpendSchema =
  SchemaFactory.createForClass(SupportAiSpend);

SupportAiSpendSchema.index(
  { month: 1 },
  { unique: true, name: 'uniq_support_ai_spend_month' },
);
