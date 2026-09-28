import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type PointDocument = HydratedDocument<Point>;

@Schema({ timestamps: true })
export class Point {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ required: false })
  conversion_id: number;

  @Prop({ type: Types.ObjectId, required: false, ref: 'User' })
  referral_id: Types.ObjectId;

  @Prop({ required: true })
  point: number;

  @Prop({ required: true })
  type: string; // add, remove

  @Prop({ required: true })
  action: string; // signup, referral, purchase

  /**
   * Durable business-effect identity. Legacy rows intentionally have no key;
   * the partial unique index therefore does not reinterpret historical absence
   * as proof that a payout is missing.
   */
  @Prop({ type: String, required: false })
  idempotency_key?: string;
}

export const PointSchema = SchemaFactory.createForClass(Point);
PointSchema.index(
  { idempotency_key: 1 },
  {
    name: 'uniq_point_idempotency_key',
    unique: true,
    partialFilterExpression: {
      idempotency_key: { $type: 'string', $gt: '' },
    },
  },
);

/**
 * Hot-query read indexes (2026-09 audit). `PointSchema` is auto-indexed, so
 * these declarations build on a fresh environment. On an existing database the
 * owner builds them first, one at a time, with
 * `npm run migrate:hot-query-indexes` (see docs/mongo-index-baseline.md); the
 * explicit names make the later deploy-time autoIndex pass a no-op instead of
 * an IndexOptionsConflict.
 *
 * `{ user_id, type }`: the balance read `PointService.getPoint` (two
 * aggregations, `type: 'add'` and `type: 'remove'`), the per-user quest range
 * sums, the leaderboard filter for one member, and the purchase-credit
 * duplicate check (`user_id`, `type`, plus `conversion_id`/`action` as residual
 * filters). `user_id` leads, so the referral list (`{ user_id, action }`) also
 * seeks on the prefix.
 */
export const POINT_USER_TYPE_INDEX = {
  name: 'point_user_type_v1',
  key: { user_id: 1, type: 1 },
} as const;
PointSchema.index(POINT_USER_TYPE_INDEX.key, {
  name: POINT_USER_TYPE_INDEX.name,
});

/**
 * `{ action, type, createdAt }`: the quest leaderboard referral-bonus sum
 * (`action: 'referral'`, `type: 'add'`, a `createdAt` range). Equality fields
 * first, range last. The social-quest sum (`action` anchored regex, `type`,
 * `updatedAt` range) reaches the `action` prefix as well.
 */
export const POINT_ACTION_TYPE_CREATED_INDEX = {
  name: 'point_action_type_created_at_v1',
  key: { action: 1, type: 1, createdAt: 1 },
} as const;
PointSchema.index(POINT_ACTION_TYPE_CREATED_INDEX.key, {
  name: POINT_ACTION_TYPE_CREATED_INDEX.name,
});
