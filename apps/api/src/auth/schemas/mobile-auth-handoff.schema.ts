import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MobileAuthHandoffDocument = HydratedDocument<MobileAuthHandoff>;

/**
 * Short-lived single-use code for native ↔ browser social login handoff.
 *
 * Written by `POST /auth/mobile/handoff` after a successful web social login,
 * consumed (deleted) by `POST /auth/mobile/callback` when the native app
 * redeems `code` + `state` + the device-only verifier from the deep link. TTL
 * prunes orphaned rows. State is hashed so the database never stores a
 * redeemable callback tuple.
 */
@Schema({ timestamps: true })
export class MobileAuthHandoff {
  @Prop({ required: true, unique: true, index: true })
  code_hash: string;

  @Prop({ required: true, index: true })
  state_hash: string;

  @Prop({ required: true })
  code_challenge: string;

  @Prop({ required: true })
  user_id: string;

  /** Extra MobileSession fields (email, username, …) — never secrets. */
  @Prop({ type: Object, required: true, default: {} })
  session: Record<string, string | boolean | null>;
}

export const MOBILE_AUTH_HANDOFF_TTL_SECONDS = 2 * 60;

export const MobileAuthHandoffSchema =
  SchemaFactory.createForClass(MobileAuthHandoff);

MobileAuthHandoffSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: MOBILE_AUTH_HANDOFF_TTL_SECONDS },
);
