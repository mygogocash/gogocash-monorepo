import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type TermsAcceptanceDocument = HydratedDocument<TermsAcceptance>;

@Schema({ collection: 'terms_acceptances', timestamps: false })
export class TermsAcceptance {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  user_id!: Types.ObjectId;
  @Prop({ required: true }) version!: string;
  @Prop({ required: true, match: /^[a-f0-9]{64}$/ }) content_sha256!: string;
  @Prop({ required: true }) accepted_at!: Date;
  @Prop({
    type: String,
    required: true,
    enum: ['registration', 'reauthenticated_acceptance'],
  })
  source!: 'registration' | 'reauthenticated_acceptance';
}

export const TermsAcceptanceSchema =
  SchemaFactory.createForClass(TermsAcceptance);
TermsAcceptanceSchema.index(
  { user_id: 1, version: 1, content_sha256: 1 },
  { unique: true, name: 'uniq_user_terms_acceptance' },
);
