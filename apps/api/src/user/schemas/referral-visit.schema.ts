import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import { REFERRAL_VISIT_STEPS } from '../referral-visit';

export type ReferralVisitDocument = HydratedDocument<ReferralVisit>;

/**
 * One invited friend, walking through one invitation.
 *
 * `ReferralLinkOpen` beside this counts OPENS and identifies nobody. It answers
 * "how many" and cannot answer "how far", because two rows from the same person
 * are indistinguishable from two people. This collection answers "how far", and
 * pays for it by holding a pseudonymous thread.
 *
 * The thread is a VIEW ID — a one-way HMAC of the install's PDPA consent id,
 * never the consent id itself (see `referral-view-id.ts`). So the row can
 * recognise a returning visitor, and nothing in it can be turned back into the
 * identifier the rest of the system knows that install by.
 *
 * Owner's decision on 2026-09-15, which SUPERSEDES the counts-only call of the
 * day before: a friend gets a temporary identity for the life of the invitation
 * so the dead spot in the flow can be found, and it deletes itself afterwards.
 * What survives the deletion is `ReferralFunnelDay` — device and dead spot as
 * pure counts, with no thread at all.
 *
 * How much is held depends on what the friend agreed to, not whether they are
 * held at all:
 *   - ticked the box -> everything, `trail` included;
 *   - did not tick   -> device, steps reached, and the refusal itself.
 * Recording the refusal is the point of recording it: a friend who says no and
 * leaves is the most important row in the funnel, and gating them out would
 * make the biggest drop-off the one place we are blind.
 */
@Schema({ timestamps: true, collection: 'referralvisits' })
export class ReferralVisit {
  /**
   * The pseudonymous thread. `c:…` while they are a stranger, `u:…` once they
   * have an account — the conversion the owner chose over deleting and
   * restarting, so one invitation stays one story from click to first purchase.
   */
  @Prop({ type: String, required: true })
  view_id: string;

  /** The invite, normalised exactly as `recordReferralLinkOpen` normalises it. */
  @Prop({ type: String, required: true })
  referral_code: string;

  /** How the invite arrived. Only the client can observe this (#2739). */
  @Prop({
    type: String,
    enum: ['ref', 'referral_id', 'liff_state'],
    default: null,
  })
  link_shape: string | null;

  /**
   * One word from a fixed list — never the raw agent string, which would be a
   * fingerprint and would outlive the deletion this row promises.
   */
  @Prop({ type: String, required: true })
  device: string;

  /** Whether this friend agreed to be followed through the flow. */
  @Prop({ type: Boolean, required: true })
  consent_granted: boolean;

  /**
   * Every step reached, unordered and without repeats. The dead spot is the
   * furthest of them — see `referralVisitFurthestStep`. Stored as a set rather
   * than a high-water mark so a beacon that arrives out of order, or twice,
   * cannot move the answer backwards or count a person again.
   */
  @Prop({ type: [String], default: [] })
  steps_reached: string[];

  /**
   * The timed trail, and the only field that needs the friend's agreement.
   * Capped in the writer; a cap enforced only there is still a cap, because
   * nothing else writes this collection.
   */
  @Prop({
    type: [
      {
        _id: false,
        step: { type: String, enum: REFERRAL_VISIT_STEPS },
        at: Date,
      },
    ],
    default: [],
  })
  trail: { step: string; at: Date }[];

  @Prop({ type: Date, required: true })
  first_seen_at: Date;

  @Prop({ type: Date, required: true })
  last_seen_at: Date;

  /**
   * Deletion point, ninety days from the LATEST click rather than the first —
   * silence expires a trail, not age. Owner's decision 2026-09-15.
   *
   * ABSENT means never: the writer unsets it once the friend has an account,
   * because the self-destruct exists to clear away strangers and they have
   * stopped being one. Mongo's TTL ignores a document whose field is missing,
   * so "no expiry" needs no second mechanism to be true.
   */
  @Prop({ type: Date })
  expires_at?: Date;
}

export const ReferralVisitSchema = SchemaFactory.createForClass(ReferralVisit);

/*
 * The thread's identity. Unique because two rows for the same person on the
 * same invitation would split one journey in half and quietly double every
 * count taken from it.
 */
ReferralVisitSchema.index(
  { view_id: 1, referral_code: 1 },
  { name: 'referral_visit_view_code', unique: true },
);

/*
 * Deletion is the promise, not housekeeping. Nothing else sweeps this
 * collection, so without this index the ninety days would simply not happen.
 */
ReferralVisitSchema.index(
  { expires_at: 1 },
  { name: 'ttl_referral_visit', expireAfterSeconds: 0 },
);

/* The funnel screen reads one inviter's visits, most recent first. */
ReferralVisitSchema.index(
  { referral_code: 1, last_seen_at: -1 },
  { name: 'referral_visit_code_last_seen' },
);
