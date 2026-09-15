import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ReferralLinkOpenDocument = HydratedDocument<ReferralLinkOpen>;

/**
 * One row per invite link OPENED (#2608).
 *
 * Until this existed the referral funnel began at signup. A friend who opened a
 * link and did not finish left no trace anywhere we own, so "where does the flow
 * die" had no answer and a member who lost a bonus to a dropped link had nothing
 * to appeal with.
 *
 * Rows are written from the CLIENT's capture step, via
 * `POST /user/referral-link-open` (#2739). The first version wrote them from
 * `GET /user/referrer/:code` instead, believing a card read meant a link had
 * just been opened. It does not: that endpoint is called from an effect fed by
 * persisted referral state, so it re-fires on every auth-screen mount for the
 * life of the attribution window, and it never receives the link shape at all.
 *
 * NOTHING HERE IDENTIFIES THE PERSON WHO OPENED IT. No id, no device, no
 * address, no fingerprint. The owner's call on 2026-09-14: counts and stages
 * only. That is also what PDPA requires of us — someone who opens a link and
 * walks away never became a member, and holding a profile on them would be
 * keeping records on a stranger. The consequence is deliberate and worth
 * stating: an open can never be matched back to one specific friend later, so
 * a missing inviter is repaired through a submitted claim, not automatically.
 *
 * The code itself is not personal data of the OPENER — it identifies the
 * INVITER, who is a member and already owns it publicly on their own link.
 *
 * SUPERSEDED IN PART, 2026-09-15. The owner changed the call the following day:
 * a visiting friend now also gets a temporary, self-deleting identity so the
 * dead spot in the flow can actually be found. That lives in `ReferralVisit`,
 * beside this, and everything above still describes THIS collection exactly —
 * it identifies nobody and it never will. What is no longer certain is the last
 * consequence: for a friend whose phone sent the consent header, repeat opens
 * can now be told from repeat people, and joining an open to a later signup
 * becomes possible rather than structurally impossible.
 */
@Schema({ timestamps: true, collection: 'referrallinkopens' })
export class ReferralLinkOpen {
  /**
   * The invite value exactly as the link carried it, normalised the same way
   * the resolver normalises it. Both live shapes land here: the six-character
   * code from `?ref=`, and the inviter's raw id from a legacy `?referral_id=`.
   */
  @Prop({ type: String, required: true })
  referral_code: string;

  /**
   * Which link shape it arrived on, so a failing shape can be told apart.
   *
   * All three the client can produce. `liff_state` is a LINE arrival, whose
   * code is unwrapped from `liff.state` on the device; by the time a value
   * reaches the server it looks exactly like an ordinary `ref`, which is why
   * this can only ever be reported rather than derived (#2739).
   */
  @Prop({
    type: String,
    required: true,
    enum: ['ref', 'referral_id', 'liff_state'],
  })
  link_shape: string;

  /**
   * Whether the value matched a member we could show a card for.
   *
   * This is the bad-link signal, and it is the owner's own definition of one:
   * anything that stops a friend creating an account from an invitation. A run
   * of `false` on one code means that code is dead in the wild — mistyped in a
   * poster, truncated by a chat client, or belonging to a disabled account —
   * and the friend was shown nothing, whatever they did next.
   */
  @Prop({ type: Boolean, required: true })
  resolved: boolean;

  /**
   * Deletion point. 90 days, matching the life the owner set for a link's
   * claim on 2026-09-14: a row that outlives the window it exists to evidence
   * is data we have no remaining reason to hold.
   */
  @Prop({ type: Date, required: true })
  expires_at: Date;
}

/** The life of a link's claim, and therefore of the record of it. */
export const REFERRAL_LINK_OPEN_RETENTION_DAYS = 90;

export const ReferralLinkOpenSchema =
  SchemaFactory.createForClass(ReferralLinkOpen);

/*
 * Deletion is the point, not housekeeping: the retention promise above is only
 * true if Mongo actually enforces it, and nothing else sweeps this collection.
 */
ReferralLinkOpenSchema.index(
  { expires_at: 1 },
  { name: 'ttl_referral_link_open', expireAfterSeconds: 0 },
);

/*
 * The funnel reads this newest-first and groups by code. Added while the
 * collection is empty, so it costs nothing to build now and would cost a
 * maintenance window later.
 */
ReferralLinkOpenSchema.index(
  { referral_code: 1, createdAt: -1 },
  { name: 'referral_link_open_code_created_at' },
);
