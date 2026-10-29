import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #3133 B4 (owner decision, 2 Oct 2026): the admin test-order log. Staff make
 * a real test purchase on every app release and every Monday, on Android and
 * iPhone, at the top shops, and record who, when, which phone and app
 * version, which shop and what happened.
 *
 * Staff purchases only: no member id, email, phone or amount is stored.
 *
 * No index, on purpose: a few rows a week, and every read is capped and
 * time-limited (`TrackingTestOrdersService.list`). `autoIndex: false` is the
 * repo rule, so a later declaration never builds on an API deploy.
 */
export const TRACKING_TEST_ORDER_COLLECTION = 'tracking_test_orders';

export const TRACKING_TEST_ORDER_PLATFORMS = ['android', 'ios'] as const;
export type TrackingTestOrderPlatform =
  (typeof TRACKING_TEST_ORDER_PLATFORMS)[number];

/** `waiting` until staff see the order in the app, or know it never came. */
export const TRACKING_TEST_ORDER_RESULTS = [
  'waiting',
  'tracked',
  'not_tracked',
] as const;
export type TrackingTestOrderResult =
  (typeof TRACKING_TEST_ORDER_RESULTS)[number];

export type TrackingTestOrderDocument = HydratedDocument<TrackingTestOrder>;

@Schema({
  collection: TRACKING_TEST_ORDER_COLLECTION,
  timestamps: true,
  versionKey: false,
  autoIndex: false,
})
export class TrackingTestOrder {
  /** When the test purchase was made. */
  @Prop({ type: Date, required: true })
  tested_at: Date;

  @Prop({
    type: String,
    required: true,
    enum: [...TRACKING_TEST_ORDER_PLATFORMS],
  })
  platform: TrackingTestOrderPlatform;

  /** The GoGoCash app version on the phone, for example `1.0.12 (49)`. */
  @Prop({ type: String, required: true, maxlength: 32 })
  app_version: string;

  /** The phone model, when staff note it. */
  @Prop({ type: String, required: false, maxlength: 80 })
  device?: string;

  @Prop({ type: String, required: true, maxlength: 120 })
  shop_name: string;

  @Prop({ type: Number, required: false, min: 1 })
  offer_id?: number;

  /** The shop's order number of the test purchase. */
  @Prop({ type: String, required: false, maxlength: 64 })
  order_number?: string;

  @Prop({
    type: String,
    required: true,
    enum: [...TRACKING_TEST_ORDER_RESULTS],
    default: 'waiting',
  })
  result: TrackingTestOrderResult;

  /** The partner record (conversion) id, once the order is tracked. */
  @Prop({ type: String, required: false, maxlength: 16 })
  conversion_id?: string;

  @Prop({ type: String, required: false, maxlength: 500 })
  note?: string;

  /** Who recorded it: the signed-in admin, from the token. */
  @Prop({ type: String, required: true })
  recorded_by_id: string;

  @Prop({ type: String, required: true })
  recorded_by_label: string;

  @Prop({ type: Date, required: false })
  result_updated_at?: Date;

  @Prop({ type: String, required: false })
  result_updated_by_id?: string;

  @Prop({ type: String, required: false })
  result_updated_by_label?: string;
}

export const TrackingTestOrderSchema =
  SchemaFactory.createForClass(TrackingTestOrder);
