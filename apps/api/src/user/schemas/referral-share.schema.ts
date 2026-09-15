import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { REFERRAL_SHARE_CHANNELS } from '../referral-share';

export type ReferralShareDocument = HydratedDocument<ReferralShare>;

/**
 * One row per invite link a member actually SENT.
 *
 * The funnel used to start at the friend's click, which silently assumed every
 * invitation reaches somebody. Without this row, a member who shares ten links
 * and gets one open is indistinguishable from a member who never shares at all:
 * both are empty space above "opened". They are opposite problems — the first
 * has a link nobody acts on, the second has a member who needs a reason to
 * invite — and they need opposite fixes.
 *
 * Written on the INVITER's own action, on their own screen, about their own
 * code. No consent gate, and the difference from `ReferralVisit` is the whole
 * reason why: this is a signed-in member's activity in their own account, not
 * observation of a stranger who has no account and agreed to nothing.
 *
 * Not deduplicated. Five copies of the same link is five attempts to invite.
 */
@Schema({ timestamps: true, collection: 'referralshares' })
export class ReferralShare {
  /** The member who sent it, taken from the bearer and never from the body. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  referrer_id: Types.ObjectId;

  /**
   * Their own invite code, normalised by the one normaliser the whole funnel
   * uses. A share filed under a differently shaped code could never be joined
   * to the opens it produced, which is the only question this row exists for.
   */
  @Prop({ type: String, required: true })
  referral_code: string;

  /** How it was sent, from the fixed list the screen can produce. */
  @Prop({ type: String, required: true, enum: REFERRAL_SHARE_CHANNELS })
  channel: string;

  @Prop({ type: Date, required: true })
  shared_at: Date;

  /**
   * The same ninety days the rest of the funnel keeps, deliberately.
   *
   * "Sent" and "opened" only mean anything measured over the same window: a
   * share that outlived the opens it could be compared against would make every
   * recent month look worse than it was. The cost is stated plainly — an
   * all-time "links this member ever sent" is not answerable from here, and
   * would need its own running total if it is ever wanted.
   */
  @Prop({ type: Date, required: true })
  expires_at: Date;
}

export const ReferralShareSchema = SchemaFactory.createForClass(ReferralShare);

/* The retention promise, enforced by Mongo rather than by intention. */
ReferralShareSchema.index(
  { expires_at: 1 },
  { name: 'ttl_referral_share', expireAfterSeconds: 0 },
);

/*
 * The join this collection exists for: sends against opens, one code at a time.
 */
ReferralShareSchema.index(
  { referral_code: 1, shared_at: -1 },
  { name: 'referral_share_code_shared_at' },
);

/* One member's own sharing, newest first, for their page and for support. */
ReferralShareSchema.index(
  { referrer_id: 1, shared_at: -1 },
  { name: 'referral_share_referrer_shared_at' },
);
