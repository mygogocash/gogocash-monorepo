import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TermsDecisionDocument = HydratedDocument<TermsDecision>;

/**
 * Minimal contract-decision evidence. Account anonymization intentionally
 * retains these pseudonymous user-id links for legal-claims accountability;
 * direct profile identifiers are erased from User by the deletion workflow.
 */
@Schema({ collection: 'terms_decisions', timestamps: false, versionKey: false })
export class TermsDecision {
  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
    immutable: true,
  })
  user_id!: Types.ObjectId;
  @Prop({ required: true, immutable: true }) version!: string;
  @Prop({ required: true, match: /^[a-f0-9]{64}$/, immutable: true })
  content_sha256!: string;
  @Prop({
    type: String,
    required: true,
    enum: ['accepted', 'not_now'],
    immutable: true,
  })
  decision!: 'accepted' | 'not_now';
  @Prop({ required: true, immutable: true }) decided_at!: Date;
  @Prop({
    type: String,
    required: true,
    enum: ['registration', 'reauthentication_notice'],
    immutable: true,
  })
  source!: 'registration' | 'reauthentication_notice';
}

export const TermsDecisionSchema = SchemaFactory.createForClass(TermsDecision);
TermsDecisionSchema.index(
  { user_id: 1, decided_at: -1 },
  { name: 'terms_decision_user_timeline' },
);
TermsDecisionSchema.index(
  { version: 1, decision: 1, decided_at: -1 },
  { name: 'terms_decision_revision_summary' },
);

function rejectTermsDecisionMutation(): never {
  throw new Error('Terms decision events are immutable.');
}

TermsDecisionSchema.pre('updateOne', rejectTermsDecisionMutation);
TermsDecisionSchema.pre('updateMany', rejectTermsDecisionMutation);
TermsDecisionSchema.pre('replaceOne', rejectTermsDecisionMutation);
TermsDecisionSchema.pre('findOneAndUpdate', rejectTermsDecisionMutation);
TermsDecisionSchema.pre('findOneAndReplace', rejectTermsDecisionMutation);
TermsDecisionSchema.pre('deleteOne', rejectTermsDecisionMutation);
TermsDecisionSchema.pre(
  'deleteOne',
  { document: true, query: false },
  rejectTermsDecisionMutation,
);
TermsDecisionSchema.pre('deleteMany', rejectTermsDecisionMutation);
TermsDecisionSchema.pre('findOneAndDelete', rejectTermsDecisionMutation);
TermsDecisionSchema.pre('bulkWrite', rejectTermsDecisionMutation);
