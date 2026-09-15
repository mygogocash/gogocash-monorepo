import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type ReferralFunnelDayDocument = HydratedDocument<ReferralFunnelDay>;

/**
 * What survives the ninety days: how many people got how far, on what.
 *
 * This is the owner's "keep the statistic of invited friend device and dead
 * spot" — the half of the bargain that makes deleting the other half safe.
 * There is no identity here of any kind, not even a pseudonymous one, so a row
 * cannot be traced to a person and never needs to expire.
 *
 * It is written FORWARD, one increment the first time a visitor reaches a step,
 * rather than summarised out of `ReferralVisit` before its TTL fires. A job
 * that had to rescue statistics ahead of a deletion would lose them for good
 * the first night it failed to run, and the loss would be invisible for three
 * months. Counting as it happens means the deletion has nothing left to rescue.
 *
 * Reading it: the count at each step is how many REACHED that step, so the
 * number who died at a step is that step's count minus the next step's. Stored
 * as reached-counts rather than died-counts because a visitor's dead spot moves
 * as they progress, and a stored answer that has to be moved is an answer that
 * will one day be wrong.
 */
@Schema({ timestamps: true, collection: 'referralfunneldays' })
export class ReferralFunnelDay {
  /** Calendar day in Asia/Bangkok, `YYYY-MM-DD` — the clock the business uses. */
  @Prop({ type: String, required: true })
  day: string;

  /** One word from the fixed device list. */
  @Prop({ type: String, required: true })
  device: string;

  /** A step from `REFERRAL_VISIT_STEPS`. */
  @Prop({ type: String, required: true })
  step: string;

  /**
   * Whether these people had agreed to be followed. Kept as a dimension rather
   * than filtered out, because "how many refuse, and where" is a question the
   * owner asked directly and cannot be answered from consented traffic alone.
   */
  @Prop({ type: Boolean, required: true })
  consent_granted: boolean;

  @Prop({ type: Number, required: true, default: 0 })
  count: number;
}

export const ReferralFunnelDaySchema =
  SchemaFactory.createForClass(ReferralFunnelDay);

/*
 * The identity of a tally line. Unique so concurrent upserts from two landings
 * in the same second increment one row instead of racing two into existence,
 * which would under-report every busy day and only busy days.
 */
ReferralFunnelDaySchema.index(
  { day: 1, device: 1, step: 1, consent_granted: 1 },
  { name: 'referral_funnel_day_identity', unique: true },
);
