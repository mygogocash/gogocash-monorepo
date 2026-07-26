import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type LearnSsoCodeDocument = HydratedDocument<LearnSsoCode>;

/**
 * Single-use PKCE authorization code. Only the SHA-256 digest is persisted;
 * the browser receives the random raw code once and has 90 seconds to redeem it.
 */
@Schema({ timestamps: true })
export class LearnSsoCode {
  @Prop({ required: true, unique: true, index: true })
  code_hash: string;

  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true })
  user_id: Types.ObjectId;

  @Prop({ required: true })
  code_challenge: string;

  @Prop({ required: true })
  redirect_uri: string;

  @Prop({ required: false })
  locale?: string;

  @Prop({ required: false })
  region?: string;

  @Prop({ type: Date, required: true })
  expires_at: Date;
}

export const LearnSsoCodeSchema = SchemaFactory.createForClass(LearnSsoCode);

LearnSsoCodeSchema.index(
  { expires_at: 1 },
  { name: 'ttl_learn_sso_code', expireAfterSeconds: 0 },
);
