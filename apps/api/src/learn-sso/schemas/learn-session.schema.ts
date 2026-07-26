import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type LearnSessionDocument = HydratedDocument<LearnSession>;

/**
 * Learn-only browser session. This is deliberately not a JWT: no existing
 * customer or money-path guard can interpret it as authority.
 */
@Schema({ timestamps: true })
export class LearnSession {
  @Prop({ required: true, unique: true, index: true })
  token_hash: string;

  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true })
  user_id: Types.ObjectId;

  @Prop({ required: false })
  locale?: string;

  @Prop({ required: false })
  region?: string;

  @Prop({ type: Date, required: true })
  expires_at: Date;
}

export const LearnSessionSchema = SchemaFactory.createForClass(LearnSession);

LearnSessionSchema.index(
  { expires_at: 1 },
  { name: 'ttl_learn_session', expireAfterSeconds: 0 },
);
