import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const DAILY_CHECKIN_COLLECTION = 'daily_checkins';

export type DailyCheckinDocument = HydratedDocument<DailyCheckin>;

/**
 * One row per member per Bangkok day they claimed Daily Rewards. The row, its
 * points-ledger entry and (on Day 7) the free-withdrawal coupon commit in one
 * transaction, so a row exists exactly when its grant does.
 *
 * autoIndex stays ON: a new, empty collection whose unique `(user_id, day_key)`
 * fence must exist before the first claim (same choice as
 * `rewarded_ad_permits`). The service also creates the collection and indexes
 * at module init, because a transaction must not be what creates it.
 */
@Schema({
  collection: DAILY_CHECKIN_COLLECTION,
  timestamps: { createdAt: true, updatedAt: false },
})
export class DailyCheckin {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id!: Types.ObjectId;

  /** Asia/Bangkok calendar day, `YYYY-MM-DD`, decided by the server clock. */
  @Prop({ type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ })
  day_key!: string;

  /** Day key of the cycle's Day 1; also the coupon `source_key` suffix. */
  @Prop({ type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ })
  cycle_id!: string;

  @Prop({ type: Number, required: true, min: 1, max: 7 })
  cycle_day!: number;

  /** Consecutive claimed Bangkok days including this one (spans cycles). */
  @Prop({ type: Number, required: true, min: 1 })
  streak_length!: number;

  /** Base points granted, from the schedule in force at claim time. */
  @Prop({ type: Number, required: true, min: 1, max: 50 })
  points!: number;

  @Prop({ type: String, required: true })
  schedule_version!: string;

  /** `daily_checkin:{userId}:{dayKey}`, the Point row's idempotency key. */
  @Prop({ type: String, required: true })
  point_idempotency_key!: string;

  /** The Day-7 coupon this claim issued, when it issued one. */
  @Prop({ type: Types.ObjectId, required: false, ref: 'WithdrawFeeCoupon' })
  coupon_id?: Types.ObjectId;

  /**
   * Day key of the claim that was planned from this row (its successor),
   * written in the successor's transaction. That write is the claim's
   * per-member fence: two claims planned from the same last row — a double
   * tap straddling Bangkok midnight, one for day D and one for D+1 — insert
   * different `day_key`s, so without it both could commit and the D+1 row
   * would record a streak reset (`gap`) although day D was claimed. Both now
   * update this row, the loser gets a WriteConflict, and its retry plans from
   * the winner's row. Internal: not exported to the member.
   */
  @Prop({ type: String, required: false, match: /^\d{4}-\d{2}-\d{2}$/ })
  next_day_key?: string;

  createdAt?: Date;
}

export const DailyCheckinSchema = SchemaFactory.createForClass(DailyCheckin);

DailyCheckinSchema.index(
  { user_id: 1, day_key: 1 },
  { name: 'uniq_daily_checkin_user_day', unique: true },
);

DailyCheckinSchema.index(
  { user_id: 1, createdAt: -1 },
  { name: 'daily_checkin_user_created' },
);
