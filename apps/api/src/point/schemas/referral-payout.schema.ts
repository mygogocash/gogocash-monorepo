import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ReferralPayoutDocument = HydratedDocument<ReferralPayout>;

/**
 * Immutable audit trail for referral bonus payouts (MONEY / R0).
 *
 * One row per qualifying (referred friend's approved conversion). The unique
 * `idempotency_key` (derived off the referee's purchase payout key) makes the
 * audit write itself idempotent: a retried payout upserts the same row instead
 * of duplicating history. Rows are append-only, with one exception: `voided_at`
 * is set once, by the settle step when the bonus it paid is voided (#3484 S2a),
 * or by the clawback step when the friend's order of a paid bonus ends rejected
 * (18B, #4812).
 */
@Schema({ timestamps: true, collection: 'referralpayouts' })
export class ReferralPayout {
  /** User who receives the bonus (the referrer). */
  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true })
  referrer_id: Types.ObjectId;

  /** Referred friend whose approved cashback triggered the bonus. */
  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true })
  referee_id: Types.ObjectId;

  /** Network conversion id of the referee's qualifying purchase. */
  @Prop({ type: Number, required: true })
  source_conversion_id: number;

  /** The referee's own purchase payout key this bonus is derived from. */
  @Prop({ type: String, required: true })
  source_payout_key: string;

  /** Referee cashback (points) the bonus was computed against. */
  @Prop({ type: Number, required: true, min: 0 })
  source_amount: number;

  /**
   * What the friend actually received — after the system fee and the per-offer
   * Max cap. The bonus is a percentage of THIS since 2026-09-10; `source_amount`
   * above is the brand's raw payout and is kept for continuity with older rows.
   *
   * Optional so rows written before the change still validate.
   */
  @Prop({ type: Number, required: false, min: 0 })
  source_net_cashback?: number;

  /** Percentage applied (snapshot of FeeRate.referral_bonus_percent at payout). */
  @Prop({ type: Number, required: true, min: 0, max: 100 })
  percent: number;

  /** Bonus points credited to the referrer. */
  @Prop({ type: Number, required: true, min: 0 })
  bonus_amount: number;

  /** Deterministic key shared with the referrer's Point ledger row. */
  @Prop({ type: String, required: true })
  idempotency_key: string;

  /**
   * #3484 S2a: when the bonus this row paid was voided, because the friend's
   * purchase was rejected before the bonus was promoted. A voided row no longer
   * counts toward the friend's ten. Set once, by the settle step or by the
   * clawback step when the friend's order of a paid bonus ends rejected (18B,
   * #4812), and never cleared. Declared because the schema is strict.
   */
  @Prop({ type: Date, required: false })
  voided_at?: Date;

  /**
   * #3484 S2b (M1): the day the bonus was paid, stamped when its promotion wins. The
   * ledger and the insights window a paid bonus by it; an unstamped row is dated by
   * its mint. Declared because the schema is strict.
   */
  @Prop({ type: Date, required: false })
  paid_at?: Date;
}

export const ReferralPayoutSchema =
  SchemaFactory.createForClass(ReferralPayout);

ReferralPayoutSchema.index(
  { idempotency_key: 1 },
  { name: 'uniq_referral_payout_idempotency_key', unique: true },
);

/*
 * The admin ledger reads this newest-first and filters it by date (#2605).
 * Without an index that is a collection scan and a sort in memory, which is
 * fine on an empty table and not fine a year after the payout engine is turned
 * on. Added while the collection is still empty, so it costs nothing to build.
 */
ReferralPayoutSchema.index(
  { createdAt: -1 },
  { name: 'referral_payout_created_at_desc' },
);
