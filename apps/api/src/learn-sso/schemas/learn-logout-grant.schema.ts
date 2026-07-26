import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type LearnLogoutGrantDocument = HydratedDocument<LearnLogoutGrant>;

/**
 * One-time authority for the customer-origin logout handoff. The Learn service
 * receives the raw state only after revoking its opaque session; the customer
 * app must atomically consume the digest before clearing the primary session.
 */
@Schema({ timestamps: true })
export class LearnLogoutGrant {
  @Prop({ required: true, unique: true, index: true })
  state_hash: string;

  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true })
  user_id: Types.ObjectId;

  @Prop({ required: true })
  return_uri: string;

  @Prop({ type: Date, required: true })
  expires_at: Date;
}

export const LearnLogoutGrantSchema =
  SchemaFactory.createForClass(LearnLogoutGrant);

LearnLogoutGrantSchema.index(
  { expires_at: 1 },
  { name: 'ttl_learn_logout_grant', expireAfterSeconds: 0 },
);
