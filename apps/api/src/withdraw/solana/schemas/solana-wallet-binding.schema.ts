import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const SOLANA_WALLET_BINDING_COLLECTION = 'solana_wallet_bindings';

/**
 * The 409 code for a wallet already bound to another account (contract v0
 * §6.8, §7.2). It is mapped from `uniq_solana_wallet_binding_recipient` by
 * index name, never by message text, and the E11000 `keyValue` (the wallet
 * address) is never logged.
 */
export const SOLANA_RECIPIENT_IN_USE = 'SOLANA_RECIPIENT_IN_USE';

export type SolanaWalletBindingDocument = HydratedDocument<SolanaWalletBinding>;

/**
 * #2986 — one wallet per member and one member per wallet (contract v0 §6.8,
 * D-L6). Written at the first verified submit, after the consent signature
 * proved the member controls the wallet, so a challenge alone never binds and
 * nobody can squat a wallet without its key (§7.6).
 *
 * `recipient` is base58 and case-sensitive: the unique index uses binary
 * collation, and the field never lowercases, uppercases or trims.
 *
 * autoIndex stays ON: a new, empty collection, and both unique indexes must
 * exist before the first binding.
 */
@Schema({ collection: SOLANA_WALLET_BINDING_COLLECTION })
export class SolanaWalletBinding {
  @Prop({ type: String, required: true })
  recipient: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true, enum: ['devnet', 'mainnet'] })
  cluster: 'devnet' | 'mainnet';

  /** `consent` on devnet (first verified submit), `pinned` on mainnet. */
  @Prop({ type: String, required: true, enum: ['consent', 'pinned'] })
  source: 'consent' | 'pinned';

  @Prop({ type: Date, required: true })
  bound_at: Date;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  first_withdrawal_id: Types.ObjectId;
}

export const SolanaWalletBindingSchema =
  SchemaFactory.createForClass(SolanaWalletBinding);

SolanaWalletBindingSchema.index(
  { recipient: 1 },
  {
    name: 'uniq_solana_wallet_binding_recipient',
    unique: true,
    collation: { locale: 'simple' },
  },
);
SolanaWalletBindingSchema.index(
  { user_id: 1 },
  { name: 'uniq_solana_wallet_binding_user_id', unique: true },
);
