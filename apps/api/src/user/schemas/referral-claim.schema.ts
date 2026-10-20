import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import { REFERRAL_EVIDENCE } from '../referral-attribution';
import {
  REFERRAL_CLAIM_METHODS,
  REFERRAL_CLAIM_STATUSES,
} from '../referral-claim';

export type ReferralClaimDocument = HydratedDocument<ReferralClaim>;

/**
 * One member saying "I invited this friend, and it was never counted" (C3/A3).
 *
 * An invitation is lost more often than it looks — a link opened in one browser
 * and finished in another, or an app that strips the code. The invitation
 * happened; we never saw it.
 *
 * A row here is a REQUEST, never a payment. It is created by the INVITER
 * (owner call 2026-09-17 — the friend gains nothing by filing it, so the person
 * whose earnings went missing is the one who reports it), and settled by a
 * person in the admin queue. There is no automatic approval: the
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
  /**
   * The FRIEND — the account an approval would write `referred_by` onto.
   *
   * Resolved from the detail the inviter typed WHEN THE CLAIM WAS FILED, and
   * stored rather than re-derived at approval time: an email or phone can move
   * to another account, and an operator must approve the person the inviter
   * actually named, not whoever holds that detail by the time somebody reaches
   * the queue.
   *
   * Named `claimant_id` because it is the account being claimed, and because
   * `settleReferralClaim` and the one-open-claim index both already key on it.
   *
   * ABSENT on a `not_found` or `unmatched` row, which is the whole point of
   * those statuses: the inviter named somebody we could not match, so there is
   * no account to hold. An operator who finds the account by hand writes it
   * here when they approve an `unmatched` row (#3672).
   */
  @Prop({ type: Types.ObjectId, ref: 'User', required: false })
  claimant_id?: Types.ObjectId;

  /**
   * Which detail the inviter gave, never the detail itself.
   *
   * We already hold the friend's email and phone on their own account, so a
   * second copy here would add PDPA surface for no gain. An operator needs to
   * know how the friend was named — a User ID is a stronger claim than a phone
   * number somebody could have guessed — and that is what this records.
   */
  @Prop({ type: String, required: false, enum: REFERRAL_CLAIM_METHODS })
  named_by?: string;

  /**
   * How we know this attribution is true (owner call 2026-09-17).
   *
   * `named_by` answers "which detail did a person type"; this answers "why
   * should anyone believe it", and they are not the same question. A row the
   * reconciler wrote because our own funnel watched the friend arrive has no
   * typed detail at all and the strongest evidence there is — so `named_by` is
   * optional and this is what carries the weight.
   *
   * The owner's decision was to credit on a report AND record which rows were
   * proven rather than trusted, so that if this is ever abused the abuse is
   * visible instead of invisible. That is only possible if the difference is
   * written down at the moment of crediting. This is where it is written down.
   */
  @Prop({ type: String, required: false, enum: REFERRAL_EVIDENCE })
  evidence?: string;

  /**
   * What the inviter's own list shows back to them — `friend•••`, `081•••5678`.
   *
   * The masked form is what is STORED. The typed value never is: we already
   * hold the friend's email and phone on their own account, and for a row that
   * matched nobody we would otherwise be keeping a contact detail for somebody
   * who is not even a member.
   */
  @Prop({ type: String, required: false })
  masked?: string;

  /**
   * The code typed on the friend-side form this replaced (owner call
   * 2026-09-17). Optional so rows written by that shape still read, and never
   * written by the inviter route: the inviter types a friend, not a code.
   */
  @Prop({ type: String, required: false })
  referral_code?: string;

  /** The member filing it, taken from the bearer and never from the body. */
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
 * One open claim per FRIEND, enforced by the database rather than by the check
 * in `decideReferralClaimEligibility` alone. Two requests landing together
 * would both read "no pending claim" and both insert; a partial index over
 * pending rows is the only thing that actually stops it.
 *
 * Keyed on the friend rather than the filer on purpose: an inviter may be
 * missing several friends and must be able to report each, but two inviters
 * must never both have an open claim on the same account.
 */
ReferralClaimSchema.index(
  { claimant_id: 1 },
  { partialFilterExpression: { status: 'pending' }, unique: true },
);

/** The queue's own read: oldest first, so nobody waits behind a newer claim. */
ReferralClaimSchema.index({ status: 1, createdAt: 1 });

/*
 * One friend's claims by status (#2819): the phone-sign-in rescue asks for a
 * friend's APPROVED claims to see how their inviter was established. The index
 * above keyed on `claimant_id` is partial over pending rows and cannot serve
 * that read, so without this one it would walk every approved claim through
 * `{ status, createdAt }` on each phone sign-in.
 *
 * Reaches production through Mongoose autoIndex on connect: this schema does
 * not opt out and the app-level MongooseModule.forRoot leaves autoIndex at its
 * default. The collection holds only claims, so the build on the first
 * connect after deploy is small.
 */
ReferralClaimSchema.index({ claimant_id: 1, status: 1 });

/*
 * One inviter's own reports, newest first (#3672): the Missing friend page now
 * lists every report a member sent, not only the misses, so the read is keyed
 * on the inviter alone. Reaches production through autoIndex like the one
 * above; the collection is small.
 */
ReferralClaimSchema.index({ inviter_id: 1, createdAt: -1 });
