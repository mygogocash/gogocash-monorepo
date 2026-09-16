import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { REFERRAL_CLAIM_STATUSES } from '../referral-claim';

export type ReferralClaimDocument = HydratedDocument<ReferralClaim>;

/**
 * One member saying "somebody invited me, and it was not counted" (C3/A3).
 *
 * An invitation is lost more often than it looks — a link opened in one browser
 * and finished in another, or an app that strips the code. The invitation
 * happened; we never saw it.
 *
 * A row here is a REQUEST, never a payment. It is created by the friend, and
 * settled by a person in the admin queue. There is no automatic approval: the
 * reason a claim exists at all is that the evidence is missing, and a rule that
 * could settle it without evidence would settle the fraudulent ones too.
 *
 * Approval writes `User.referred_by` and nothing else. That is the field the
 * bonus engine already reads at conversion time, so the inviter earns from the
 * friend's NEXT approved conversion. Purchases already settled are not
 * reopened — paid money is never recalculated.
 *
 * No TTL. A decided claim is the audit trail for a change to who earns from
 * whom, and that outlives the ninety days a stranger's visit gets.
 */
@Schema({ timestamps: true, collection: 'referralclaims' })
export class ReferralClaim {
  /** The member filing it, taken from the bearer and never from the body. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  claimant_id: Types.ObjectId;

  /** The code they typed, normalised by the one normaliser the funnel uses. */
  @Prop({ type: String, required: true })
  referral_code: string;

  /**
   * The member that code resolved to WHEN THE CLAIM WAS FILED.
   *
   * Stored rather than re-derived at approval time: a code can be reassigned,
   * and an operator must approve the person the friend actually named, not
   * whoever holds that code by the time somebody gets to the queue.
   */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  inviter_id: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    enum: REFERRAL_CLAIM_STATUSES,
    default: 'pending',
  })
  status: string;

  /**
   * The operator who settled it, stored as a plain identifier like every other
   * reviewed record in this codebase (offers, withdrawals, reward manifests).
   */
  @Prop({ type: String })
  decided_by?: string;

  @Prop({ type: Date })
  decided_at?: Date;

  /** Why it was refused, in the operator's own words. Shown to nobody yet. */
  @Prop({ type: String })
  decided_reason?: string;
}

export const ReferralClaimSchema = SchemaFactory.createForClass(ReferralClaim);

/*
 * One open claim per member, enforced by the database rather than by the check
 * in `decideReferralClaimEligibility` alone. Two requests landing together
 * would both read "no pending claim" and both insert; a partial index over
 * pending rows is the only thing that actually stops it.
 */
ReferralClaimSchema.index(
  { claimant_id: 1 },
  { partialFilterExpression: { status: 'pending' }, unique: true },
);

/** The queue's own read: oldest first, so nobody waits behind a newer claim. */
ReferralClaimSchema.index({ status: 1, createdAt: 1 });
