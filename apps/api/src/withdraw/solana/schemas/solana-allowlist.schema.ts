import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const SOLANA_ALLOWLIST_COLLECTION = 'solana_allowlist';

export type SolanaAllowlistEntryDocument =
  HydratedDocument<SolanaAllowlistEntry>;

/**
 * #2986 — the Solana pilot allowlist (contract v0 §6.8, §7.6, D-L9). The rail
 * is fail-closed: a member with no entry sees it as disabled. On mainnet the
 * entry pins the one wallet the member may withdraw to; on devnet `wallet` is
 * absent. Entries are written only by audited superadmin routes (§7.3).
 *
 * autoIndex stays ON: a new, empty collection, and the unique `user_id` must
 * exist before the first entry.
 */
@Schema({ collection: SOLANA_ALLOWLIST_COLLECTION })
export class SolanaAllowlistEntry {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  /** Pinned wallet, mainnet only. Base58, case-sensitive. */
  @Prop({ type: String, required: false })
  wallet?: string;

  /** Admin user id. */
  @Prop({ type: String, required: true })
  added_by: string;

  @Prop({ type: Date, required: true })
  added_at: Date;

  @Prop({ type: String, required: true })
  reason: string;
}

export const SolanaAllowlistEntrySchema =
  SchemaFactory.createForClass(SolanaAllowlistEntry);

SolanaAllowlistEntrySchema.index(
  { user_id: 1 },
  { name: 'uniq_solana_allowlist_user_id', unique: true },
);
