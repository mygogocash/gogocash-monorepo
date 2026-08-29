import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * #810 — a pending email OTP for claiming a MyCashback account, plus the
 * provenance of the claim it authorises.
 *
 * Separate from `UserContactOtp` (which verifies a contact the customer is
 * putting ON their own profile) because this one authorises MONEY: it decides
 * which MyCashback balances a GoGoCash account may spend. Keeping them apart
 * means a proof minted for a profile edit can never be spent as a link proof,
 * and the two can have different lifetimes and audit requirements without one
 * loosening the other.
 *
 * The row survives verification deliberately. `mycashback_linked_ids` records
 * WHAT was linked; this records HOW and WHEN — the channel, the contact proven,
 * and the accounts that claim granted. Recycled Thai mobile numbers mean a
 * technically-valid claim can still be the wrong person, so a link has to be
 * reversible with evidence rather than by guesswork.
 */
@Schema({ timestamps: true, collection: 'mycashbackclaimotps' })
export class MyCashbackClaimOtp {
  @Prop({ required: true, index: true, type: Types.ObjectId })
  userId: Types.ObjectId;

  /**
   * Lookup channel the operator proved. Member self-claim only ever wrote
   * `email`. Admin phone lookups still email the code; they store `phone` so
   * verify re-resolves the number, not the delivery address.
   */
  @Prop({ required: true, enum: ['email', 'phone'] })
  channel: string;

  /** The normalised contact the operator typed (MyCashback email or phone). */
  @Prop({ required: true })
  target: string;

  /** Address the code was emailed to. Set by the admin path. */
  @Prop({ required: false })
  deliveryEmail?: string;

  /** sha256 of the code, or CONSUMED once spent so it cannot be replayed. */
  @Prop({ required: true })
  otpHash: string;

  @Prop({ required: true })
  expiresAt: Date;

  @Prop({ default: 0 })
  attempts: number;

  @Prop({ default: false })
  verified: boolean;

  /** Accounts this claim actually linked. Empty until verify succeeds. */
  @Prop({ type: [Types.ObjectId], default: [] })
  linkedMyCashbackIds: Types.ObjectId[];

  /** Accounts refused because another user already held them (E11000). */
  @Prop({ type: [Types.ObjectId], default: [] })
  conflictedMyCashbackIds: Types.ObjectId[];

  @Prop({ type: Date, default: null })
  verifiedAt: Date | null;
}

export type MyCashbackClaimOtpDocument = HydratedDocument<MyCashbackClaimOtp>;

export const MyCashbackClaimOtpSchema =
  SchemaFactory.createForClass(MyCashbackClaimOtp);

// One row per (user, channel, target): re-requesting replaces the code
// rather than leaving several valid ones outstanding.
MyCashbackClaimOtpSchema.index(
  { userId: 1, channel: 1, target: 1 },
  { name: 'uniq_mycashback_claim_target', unique: true },
);

// One *live* OTP per contact, across admins and GoGoCash users. Expired rows
// are deleted before mint so this slot can be reused.
MyCashbackClaimOtpSchema.index(
  { channel: 1, target: 1 },
  {
    name: 'uniq_live_mycashback_claim_contact',
    unique: true,
    partialFilterExpression: {
      verified: false,
      otpHash: { $ne: 'consumed' },
    },
  },
);
