import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ReferralProgrammeDocument = HydratedDocument<ReferralProgramme>;

/**
 * The value every document in this collection carries in `singleton_key`.
 *
 * A constant rather than an id, because its only job is to give the unique
 * index below something to collide on: with one legal value, a second document
 * cannot be inserted. `ensureStartLine` writes it explicitly rather than
 * leaning on the schema default, so the guard holds even where an upsert is
 * built without Mongoose's `setDefaultsOnInsert`.
 */
export const REFERRAL_PROGRAMME_SINGLETON_KEY = 'referral-programme';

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
   * The Referral bonus switch (#3101): whether a friend who signs up now earns
   * their inviter a bonus. Copied onto each new account as
   * `User.referral_bonus_eligible`; the live value never re-decides a friend
   * who already signed up. Absent or anything but `true` is off. Replaces the
   * retired `REFERRAL_BONUS_ENABLED` environment variable.
   */
  @Prop({ type: Boolean, required: false })
  referral_bonus_enabled?: boolean;

  /**
   * The emergency hold, the "pay later" button. `true` holds every referral
   * bonus payment without settling it; held purchases are paid after it is
   * released. It never changes who qualifies.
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
   * #2586 — when the approved referral rules (`REFERRAL_V2_ENABLED`) were
   * first seen switched on. Friends who joined before it stay on the old
   * rules. System-stamped, written once, never moved, and not operator-edited,
   * for the same reasons as `inviter_bonus_started_at` above.
   */
  @Prop({ type: Date, required: false })
  referral_v2_started_at?: Date;

  /**
   * A special bonus earning period. Both ends inclusive, both required for the
   * period to mean anything — half a period is no period.
   *
   * Inside it the per-friend limit is not ENFORCED, for friends who JOINED
   * inside it, on purchases APPROVED inside it. Nothing marks the payouts it
   * produces: `referral-payout.schema.ts` has no such field, and none is
   * wanted. They are ordinary audit rows and they still count, so when the
   * period closes the limit resumes against whatever total the period left
   * behind — twelve earned inside a period means that friend never pays their
   * inviter again, eight means two are left. The enforcement itself is in
   * `referral-bonus-writer.ts`.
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

  /**
   * The same constant on every document, so that "there is only one of these"
   * stops being a convention and becomes a rule the database enforces.
   *
   * It was only ever a convention, and the convention loses a race: two
   * processes upserting into an empty collection each insert their own
   * settings document. That is not cosmetic here — every read in this module
   * takes the FIRST document it finds, so a duplicate can serve the inviter's
   * percentage from one record and the programme's start line from another.
   *
   * Defaulted, so any upsert that inserts carries it whether or not the caller
   * remembered to. A document written before this field existed carries no key
   * until something writes to it; `ensureStartLine` backfills it with a write
   * filtered on `{}`, which is why no migration is needed to acquire one.
   */
  @Prop({
    type: String,
    required: false,
    default: REFERRAL_PROGRAMME_SINGLETON_KEY,
  })
  singleton_key?: string;

  /** Who last changed the words a member reads. Never blank on a real save. */
  @Prop({ type: String, required: false })
  updated_by?: string;
}

export const ReferralProgrammeSchema =
  SchemaFactory.createForClass(ReferralProgramme);

/*
 * The rule behind the singleton, and the tiebreaker for two boots racing: the
 * loser's insert comes back E11000 instead of quietly doubling the settings.
 *
 * PARTIAL on purpose. A plain unique index would also index a document written
 * before this field existed, as null — and an environment that already holds
 * two such documents, which is exactly the damage this guards against, could
 * then never build the index at all and would stay unguarded forever. Indexing
 * only the documents that carry a key keeps it buildable everywhere.
 *
 * autoIndex stays ON, as it is for the rest of this connection: production's
 * `referralprogrammes` collection is empty so the build costs nothing, and the
 * index has to exist before the first boot that draws the start line, which is
 * the moment it is here for.
 */
ReferralProgrammeSchema.index(
  { singleton_key: 1 },
  {
    name: 'uniq_referral_programme_singleton',
    unique: true,
    partialFilterExpression: {
      singleton_key: { $type: 'string' },
    },
  },
);
