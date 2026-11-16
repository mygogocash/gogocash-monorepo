import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export const DAILY_CHECKIN_FENCE_COLLECTION =
  'daily_checkin_first_claim_fences';

export type DailyCheckinFenceDocument = HydratedDocument<DailyCheckinFence>;

/**
 * One row per member who has ever started a first claim, written ONLY by a
 * member's first claim (a claim with no earlier check-in row), inside the
 * claim's transaction (#6610). Two first claims for adjacent Bangkok days have
 * no earlier row to write in common, so nothing made them conflict and both
 * planned Day 1. Both now upsert this member's one row, so the transaction
 * port re-runs the loser, whose retry reads the winner's committed check-in.
 *
 * The row carries no information a claim reads: `claims` only exists so that
 * the update always changes the document (an update that changes nothing
 * writes nothing, and a write that does not happen cannot conflict). It is
 * written in the claim's transaction, so an aborted claim leaves none behind.
 *
 * autoIndex stays ON, as for `daily_checkins`: the unique member index must
 * exist before the first claim. The check-in port also creates the collection
 * and the index in `ensureStorage`, because a transaction must not be what
 * creates them.
 */
@Schema({ collection: DAILY_CHECKIN_FENCE_COLLECTION, timestamps: false })
export class DailyCheckinFence {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'User' })
  user_id!: Types.ObjectId;

  /** How many first-claim transactions have written this row. */
  @Prop({ type: Number, required: false, min: 0 })
  claims?: number;
}

export const DailyCheckinFenceSchema =
  SchemaFactory.createForClass(DailyCheckinFence);

DailyCheckinFenceSchema.index(
  { user_id: 1 },
  { name: 'uniq_daily_checkin_fence_user', unique: true },
);
