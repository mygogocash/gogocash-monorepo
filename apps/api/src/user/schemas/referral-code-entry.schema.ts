import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { REFERRAL_CODE_ENTRY_SOURCES } from '../referral-code-entry';

export type ReferralCodeEntryDocument = HydratedDocument<ReferralCodeEntry>;

/**
 * A code a friend typed, whether or not it was right (owner call 2026-09-17).
 *
 * "Wrong typing is their problem" — and the owner's second half of that, which
 * is the reason this collection exists: keep the wrong one anyway, as evidence.
 * A friend who types `K7M2QQ` when a real code is `K7M2QX` is one character
 * away from an invitation that happened. Throwing that away leaves an inviter
 * uncredited AND leaves us unable to say why, which is the exact silence this
 * whole programme keeps producing.
 *
 * NOT PERSONAL DATA ABOUT THE FRIEND. The stored value is an invite code — the
 * INVITER's own public identifier, printed on their own referral page for them
 * to hand out. The friend appears only as their account id, which we hold
 * anyway. That is a different footing from the visit funnel, which records
 * strangers, and is why this needs no consent gate.
 *
 * NOTHING HERE CREDITS ANYBODY. A row is a record of a keystroke. Writing
 * `referred_by` stays with `creditReferralClaimNow`, which is the one place
 * that refuses to overwrite an existing inviter.
 */
@Schema({ timestamps: true, collection: 'referralcodeentries' })
export class ReferralCodeEntry {
  /** The friend who typed it. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  user_id: Types.ObjectId;

  /**
   * The code in canonical form — uppercased, separators dropped, look-alikes
   * folded by `normalizeReferralCode`. Stored normalised so a near-miss search
   * compares like with like: `k7m2-qq` and `K7M2QQ` are one typo, not two.
   */
  @Prop({ type: String, required: true })
  typed: string;

  /**
   * Who it turned out to be, when it turned out to be anybody.
   *
   * ABSENT is the interesting case, and the whole reason rows are kept: an
   * absent owner means the friend meant to name somebody and missed.
   */
  @Prop({ type: Types.ObjectId, ref: 'User', required: false })
  resolved_inviter_id?: Types.ObjectId;

  /** Where the keystroke happened. */
  @Prop({ type: String, required: true, enum: REFERRAL_CODE_ENTRY_SOURCES })
  source: string;
}

export const ReferralCodeEntrySchema =
  SchemaFactory.createForClass(ReferralCodeEntry);

/*
 * The near-miss query: "which unresolved codes look like this real one".
 * Indexed on the stored value because that search is the entire point of
 * keeping the wrong ones, and a collection scan for it would quietly stop
 * being run.
 */
ReferralCodeEntrySchema.index(
  { typed: 1, createdAt: -1 },
  { name: 'referral_code_entry_typed' },
);
