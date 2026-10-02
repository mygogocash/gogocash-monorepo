import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const SOLANA_ATA_SPONSORSHIP_COLLECTION = 'solana_ata_sponsorships';

export type SolanaAtaSponsorshipDocument =
  HydratedDocument<SolanaAtaSponsorship>;

/**
 * #2986 — the one USDC token account GoGoCash pays for per member (contract
 * v0 §6.5, §6.8). The submit inserts it when the recipient's ATA is absent;
 * a member who already used it pays the ATA fee instead. The admin `cancel`
 * that proves a payout never landed deletes the row (§8.3), because the ATA
 * that transaction would have created never existed.
 *
 * autoIndex stays ON: a new, empty collection, and the unique `user_id` must
 * exist before the first sponsored payout.
 */
@Schema({ collection: SOLANA_ATA_SPONSORSHIP_COLLECTION })
export class SolanaAtaSponsorship {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  /** Base58, case-sensitive. */
  @Prop({ type: String, required: true })
  recipient: string;

  @Prop({ type: String, required: true })
  recipient_token_account: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  withdrawal_id: Types.ObjectId;

  @Prop({ type: Date, required: true })
  created_at: Date;
}

export const SolanaAtaSponsorshipSchema =
  SchemaFactory.createForClass(SolanaAtaSponsorship);

SolanaAtaSponsorshipSchema.index(
  { user_id: 1 },
  { name: 'uniq_solana_ata_sponsorship_user_id', unique: true },
);
