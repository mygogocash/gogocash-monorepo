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

  /** Who last changed the words a member reads. Never blank on a real save. */
  @Prop({ type: String, required: false })
  updated_by?: string;
}

export const ReferralProgrammeSchema =
  SchemaFactory.createForClass(ReferralProgramme);
