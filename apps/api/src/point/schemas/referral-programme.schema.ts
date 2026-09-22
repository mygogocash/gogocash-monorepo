import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ReferralProgrammeDocument = HydratedDocument<ReferralProgramme>;

/**
 * The operator's own words for the referral card — a singleton, like FeeRate.
 *
 * An OVERRIDE layer, never the copy itself. Every line the card can show also
 * ships inside the app in three languages; a row here replaces one of them.
 * Absent, blank, or rejected by `resolveReferralProgrammeOverrides` all mean
 * the same thing: the app's built-in sentence stands. That is what makes this
 * safe to deploy switched off — an empty collection changes nothing.
 *
 * English and Thai only. Vietnamese has no field by the owner's decision
 * (2026-09-10); a Vietnamese reader falls back to the English override rather
 * than to the app's shipped Vietnamese, so they never end up reading the
 * previous offer while everyone else reads the new one.
 *
 * `maxlength` is generous rather than tight: the body is a full paragraph, and
 * a hard stop mid-sentence is a worse failure than a long line.
 */
@Schema({ collection: 'referralprogrammes', timestamps: true })
export class ReferralProgramme {
  @Prop({ type: String, required: false, maxlength: 120 })
  cash_tag_en?: string;

  @Prop({ type: String, required: false, maxlength: 120 })
  cash_tag_th?: string;

  @Prop({ type: String, required: false, maxlength: 200 })
  cash_lead_en?: string;

  @Prop({ type: String, required: false, maxlength: 200 })
  cash_lead_th?: string;

  @Prop({ type: String, required: false, maxlength: 600 })
  cash_body_en?: string;

  @Prop({ type: String, required: false, maxlength: 600 })
  cash_body_th?: string;

  @Prop({ type: String, required: false, maxlength: 300 })
  cash_fine_en?: string;

  @Prop({ type: String, required: false, maxlength: 300 })
  cash_fine_th?: string;

  /*
   * The inviter's reward, moved here from the fee singleton and the source on
   * 2026-09-11 so it can be tuned without a release.
   *
   * All optional: an absent field falls back to REFERRAL_REWARD_DEFAULTS, which
   * reproduce exactly what the engine paid before this record existed. That is
   * what makes deploying it a no-op until somebody saves.
   */

  /** Share of the friend's cashback. Was FeeRate.referral_bonus_percent. */
  @Prop({ type: Number, required: false, min: 0, max: 100 })
  inviter_reward_percent?: number;

  /** Ceiling on one payout. 0 means NO ceiling — see referral-reward-settings. */
  @Prop({ type: Number, required: false, min: 0 })
  inviter_max_cap?: number;

  /** How many of one friend's approved conversions pay. Was a constant of 10. */
  @Prop({ type: Number, required: false, min: 1 })
  inviter_max_conversions?: number;

  /**
   * Days a NEWLY referred friend gets, from signing up, to make a purchase that
   * counts. Was a constant of 90 (#2598).
   *
   * Changing this never moves a window somebody already has: the value is
   * stamped onto the friend at registration and read from there afterwards. A
   * friend referred before this existed carries no stamp and keeps 90, which is
   * what they were promised on screen.
   */
  @Prop({ type: Number, required: false, min: 1 })
  friend_purchase_window_days?: number;

  /**
   * The operator brake. `true` stops referral bonus payouts immediately.
   *
   * Deliberately NOT named `enabled`. `REFERRAL_BONUS_ENABLED` is opt-in, so a
   * missing or mistyped variable can never silently start moving money; a field
   * here that could turn payouts ON would undo that. Both must allow a payout,
   * and either alone can stop one.
   */
  @Prop({ type: Boolean, required: false })
  referral_bonus_paused?: boolean;

  /**
   * When the referral bonus programme started paying.
   *
   * System-stamped, not operator-edited, and deliberately absent from the
   * editable field list: it is a record of something that happened, not a
   * setting. Written once, the first time the bonus is seen switched on, and
   * never rewritten — a pause and restart must not move a line that decides
   * which purchases were ever eligible.
   */
  @Prop({ type: Date, required: false })
  inviter_bonus_started_at?: Date;

  /**
   * A special bonus earning period. Both ends inclusive, both required for the
   * period to mean anything — half a period is no period.
   *
   * Inside it the per-friend limit does not apply to friends who JOINED inside
   * it, on purchases APPROVED inside it. The payouts it produces are marked on
   * the audit row so they never spend that friend's ordinary allowance once
   * the period closes.
   */
  @Prop({ type: Date, required: false })
  bonus_period_starts_at?: Date;

  @Prop({ type: Date, required: false })
  bonus_period_ends_at?: Date;

  /**
   * The campaign's own limits, active only while it runs.
   *
   * Absent means the campaign says nothing about that number and the everyday
   * one applies inside the window too. A ZERO on conversions means "no limit",
   * the way a zero on a ceiling means "no ceiling"; the everyday conversions
   * field refuses a zero, so the two can never be confused.
   */
  @Prop({ type: Number, required: false, min: 0 })
  bonus_period_max_conversions?: number;

  @Prop({ type: Number, required: false, min: 0 })
  bonus_period_max_cap?: number;

  /** Who last changed the words a member reads. Never blank on a real save. */
  @Prop({ type: String, required: false })
  updated_by?: string;
}

export const ReferralProgrammeSchema =
  SchemaFactory.createForClass(ReferralProgramme);
