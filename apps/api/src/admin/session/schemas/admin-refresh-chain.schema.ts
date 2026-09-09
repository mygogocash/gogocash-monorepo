import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import type { AdminSessionChannel } from '../admin-session.service';

export type AdminRefreshChainDocument = HydratedDocument<AdminRefreshChain>;
export const ADMIN_REFRESH_CHAIN_COLLECTION = 'admin_refresh_chains';

/**
 * One row per admin session (per device), tracking which refresh token is
 * currently live for that session.
 *
 * WHY A CHAIN AND NOT A FIELD ON THE ADMIN ROW
 *
 * Sessions are per device. An operator signed in on a laptop and a phone has
 * two live refresh chains, and a single `current_jti` on `useradmins` would let
 * each device's rotation invalidate the other's — an infinite sign-out loop
 * between two legitimate clients.
 *
 * WHAT IT BUYS
 *
 * Rotation alone does not detect theft: the presented token is replaced, but
 * the stolen copy stays cryptographically valid until it expires. Recording the
 * live `jti` turns a second use of an already-rotated token into a signal, and
 * that signal is the only way to learn about a leak without being told.
 */
@Schema({ collection: ADMIN_REFRESH_CHAIN_COLLECTION, timestamps: true })
export class AdminRefreshChain {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  admin_id!: Types.ObjectId;

  /** Stable across rotations. Carried in the refresh token's `chain` claim. */
  @Prop({ type: String, required: true, unique: true })
  chain_id!: string;

  /** Signed client boundary shared by every token in this chain. */
  @Prop({ type: String, required: true, enum: ['web', 'native', 'mcp'] })
  session_channel!: AdminSessionChannel;

  /** Native deployment epoch; rotating it invalidates every older token. */
  @Prop({ type: String, required: false })
  session_generation?: string;

  /** The ONLY refresh token that may be presented next for this chain. */
  @Prop({ type: String, required: true })
  current_jti!: string;

  /**
   * Set when a reuse is detected or the owning device explicitly signs out.
   * The chain is dead from that moment. On reuse, the legitimate holder is
   * signed out too, deliberately — once two parties hold a valid token there
   * is no way to tell which one is the operator.
   */
  @Prop({ type: Date, default: null })
  revoked_at!: Date | null;

  /**
   * TTL anchor. Matches the refresh token's own expiry, so a chain cannot
   * outlive the credential it describes and the collection self-prunes rather
   * than growing one row per session forever.
   */
  @Prop({ type: Date, required: true })
  expires_at!: Date;
}

export const AdminRefreshChainSchema =
  SchemaFactory.createForClass(AdminRefreshChain);

AdminRefreshChainSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });
