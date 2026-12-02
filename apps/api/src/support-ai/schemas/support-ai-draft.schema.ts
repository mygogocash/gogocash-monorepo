import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const SUPPORT_AI_DRAFT_COLLECTION = 'support_ai_drafts';

/** One draft per customer message. See `SupportAiStorePort`. */
@Schema({ collection: SUPPORT_AI_DRAFT_COLLECTION, versionKey: false })
export class SupportAiDraft {
  @Prop({ required: true })
  thread_id: string;

  @Prop({ required: true })
  message_id: string;

  @Prop({ required: true, enum: ['draft', 'handoff'] })
  kind: string;

  @Prop({ type: String, default: null })
  decision: string | null;

  @Prop({ type: [String], default: [] })
  bubbles: string[];

  @Prop({ required: true })
  sticker: boolean;

  @Prop({ type: String, default: null })
  handoff_reason: string | null;

  @Prop({ type: String, default: null })
  handoff_priority: string | null;

  @Prop({ type: String, default: null })
  summary_for_staff: string | null;

  @Prop({ type: [String], default: [] })
  recheck: string[];

  @Prop({ type: String, default: null })
  confidence: string | null;

  @Prop({ type: [String], default: [] })
  lookups_used: string[];

  @Prop({ required: true, min: 0 })
  cost_micros: number;

  @Prop({ required: true })
  created_at: Date;

  @Prop({ required: true })
  expire_at: Date;
}

export const SupportAiDraftSchema =
  SchemaFactory.createForClass(SupportAiDraft);

SupportAiDraftSchema.index(
  { thread_id: 1, message_id: 1 },
  { unique: true, name: 'uniq_support_ai_draft_message' },
);
SupportAiDraftSchema.index(
  { thread_id: 1, created_at: -1, _id: -1 },
  { name: 'support_ai_draft_thread_latest' },
);
SupportAiDraftSchema.index(
  { expire_at: 1 },
  { expireAfterSeconds: 0, name: 'support_ai_draft_expiry' },
);
