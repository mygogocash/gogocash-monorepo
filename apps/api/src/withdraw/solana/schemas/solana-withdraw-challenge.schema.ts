import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const SOLANA_WITHDRAW_CHALLENGE_COLLECTION =
  'solana_withdraw_challenges';

export type SolanaWithdrawChallengeDocument =
  HydratedDocument<SolanaWithdrawChallenge>;

/** §6.1: a bigint as a decimal string, no sign, exponent or leading zero. */
const DECIMAL_STRING = /^(0|[1-9][0-9]*)$/;

/**
 * #2986 — one Solana withdrawal challenge (contract v0 §4.8, §6.8): the exact
 * consent message the member signs, every input it was rendered from, and the
 * quote it locks. `_id` is the `challenge_id`. The submit copies these values
 * onto the `withdraws` row and burns the nonce by moving `state` from `issued`
 * to `consumed` in the same transaction; the row, not this document, is the
 * durable consent evidence, so challenges are purged a day after issue.
 *
 * Base58 values (keys, the recipient) are case-sensitive: nothing here
 * lowercases, uppercases or trims. Amounts are decimal strings (`*_minor` in
 * THB satang, `payout_amount_atomic` in USDC base units), never Numbers.
 *
 * autoIndex stays ON: a new, empty collection, and the unique payout id and
 * nonce must exist before the first challenge is issued.
 */
@Schema({ collection: SOLANA_WITHDRAW_CHALLENGE_COLLECTION })
export class SolanaWithdrawChallenge {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  /** Pre-allocated `_id` of the withdraws row the submit will create. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  withdrawal_id: Types.ObjectId;

  /** 32 CSPRNG bytes as lowercase hex (§5.1). */
  @Prop({ type: String, required: true, match: /^[0-9a-f]{64}$/ })
  payout_id: string;

  @Prop({ type: String, required: true, enum: ['devnet', 'mainnet'] })
  cluster: 'devnet' | 'mainnet';

  @Prop({ type: String, required: true })
  genesis_hash: string;

  @Prop({ type: String, required: true })
  program_id: string;

  @Prop({ type: String, required: true })
  usdc_mint: string;

  @Prop({ type: String, required: true })
  vault: string;

  @Prop({ type: String, required: true })
  vault_token_account: string;

  /** The wallet that must sign; strict base58, case-sensitive. */
  @Prop({ type: String, required: true })
  recipient: string;

  @Prop({ type: String, required: true })
  recipient_token_account: string;

  @Prop({ type: Boolean, required: true })
  ata_sponsored: boolean;

  // §6.3 to §6.5, in satang. `deducted_minor` is D and `fee_minor` is F in the
  // consent statement (§4.3).
  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  requested_minor: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  fee_minor: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  fee_policy_minor: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  fee_floor_minor: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  net_minor: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  value_minor: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  deducted_minor: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  remainder_minor: string;

  /** USDC base units: a u64 decimal string, at least 1 (§5.5). */
  @Prop({
    type: String,
    required: true,
    match: /^[1-9][0-9]{0,19}$/,
    validate: {
      // `match` owns the format; this adds the `<= 2^64 - 1` bound.
      validator: (value: string) =>
        !/^[0-9]+$/.test(value) || BigInt(value) <= 18446744073709551615n,
      message: '{PATH} exceeds u64',
    },
  })
  payout_amount_atomic: string;

  @Prop({
    type: String,
    required: true,
    enum: ['member_keeps_remainder', 'treasury_keeps_remainder'],
  })
  dust_policy: 'member_keeps_remainder' | 'treasury_keeps_remainder';

  // §6.6: the quote is locked here for the challenge TTL; the submit never
  // refetches it.
  @Prop({ type: String, required: true })
  fx_source: string;

  @Prop({ type: String, required: true })
  fx_raw: string;

  @Prop({ type: String, required: true, match: DECIMAL_STRING })
  fx_thb_per_usd_e8: string;

  @Prop({
    type: Number,
    required: true,
    min: 0,
    max: 10000,
    validate: Number.isSafeInteger,
  })
  fx_spread_bps: number;

  @Prop({ type: Date, required: true })
  fx_as_of: Date;

  @Prop({ type: Date, required: true })
  fx_fetched_at: Date;

  /** The exact message bytes the member signs (§4.8). */
  @Prop({ type: Buffer, required: true })
  message: Buffer;

  // The SIWS domain and URI the message was rendered with (§4.4), copied to
  // the row so the sender re-renders it byte for byte.
  @Prop({ type: String, required: true })
  domain: string;

  @Prop({ type: String, required: true })
  uri: string;

  /** 16 CSPRNG bytes as lowercase hex (§5.3); burned at submit. */
  @Prop({ type: String, required: true, match: /^[0-9a-f]{32}$/ })
  nonce: string;

  /** Integer epoch ms: the source of truth for the time window (§4.5). */
  @Prop({ type: Number, required: true, validate: Number.isSafeInteger })
  issued_at_ms: number;

  @Prop({ type: Number, required: true, validate: Number.isSafeInteger })
  expiration_ms: number;

  @Prop({
    type: String,
    required: true,
    enum: ['issued', 'consumed'],
    default: 'issued',
  })
  state: 'issued' | 'consumed';

  @Prop({ type: Date, required: false })
  consumed_at?: Date;

  /** `issued_at_ms + 24 h`; the TTL index deletes the document after it. */
  @Prop({ type: Date, required: true })
  purge_at: Date;
}

export const SolanaWithdrawChallengeSchema = SchemaFactory.createForClass(
  SolanaWithdrawChallenge,
);

// Both are on the rail's required-index list (SEC-11). A repeated payout id
// or nonce means a broken RNG, so it must be a hard error, never a second
// challenge (D-I1, D-I3).
SolanaWithdrawChallengeSchema.index(
  { payout_id: 1 },
  {
    name: 'uniq_solana_challenge_payout_id',
    unique: true,
    collation: { locale: 'simple' },
  },
);
SolanaWithdrawChallengeSchema.index(
  { nonce: 1 },
  {
    name: 'uniq_solana_challenge_nonce',
    unique: true,
    collation: { locale: 'simple' },
  },
);
SolanaWithdrawChallengeSchema.index({ user_id: 1, state: 1 });
SolanaWithdrawChallengeSchema.index(
  { purge_at: 1 },
  { name: 'ttl_solana_challenge_purge_at', expireAfterSeconds: 0 },
);
