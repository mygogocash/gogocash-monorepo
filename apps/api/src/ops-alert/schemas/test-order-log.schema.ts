import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #3133 B4 hook — append-only log of real test orders run to prove tracking
 * survives on each phone type. No admin UI in this PR: schema + service only
 * so a later admin page and Monday cron can write without inventing storage.
 *
 * PDPA: platform and app version only — no member contact, no device id.
 */
export const TEST_ORDER_LOG_COLLECTION = 'test_order_logs';

export const TEST_ORDER_PLATFORMS = ['ios', 'android'] as const;
export type TestOrderPlatform = (typeof TEST_ORDER_PLATFORMS)[number];

export const TEST_ORDER_RESULTS = ['pass', 'fail', 'blocked'] as const;
export type TestOrderResult = (typeof TEST_ORDER_RESULTS)[number];

export const TEST_ORDER_LOG_TIME_INDEX = 'test_order_log_time_v1';

export type TestOrderLogDocument = HydratedDocument<TestOrderLog>;

@Schema({ collection: TEST_ORDER_LOG_COLLECTION, versionKey: false })
export class TestOrderLog {
  @Prop({ type: Date, required: true })
  occurred_at: Date;

  @Prop({ type: String, required: true, enum: [...TEST_ORDER_PLATFORMS] })
  platform: TestOrderPlatform;

  /** App build version string, e.g. `1.0.7`. No device id. */
  @Prop({ type: String, required: true })
  app_version: string;

  /** Shop / programme name as shown to ops (catalogue label). */
  @Prop({ type: String, required: true })
  shop: string;

  @Prop({ type: Number, required: false })
  offer_id?: number;

  @Prop({ type: String, required: true, enum: [...TEST_ORDER_RESULTS] })
  result: TestOrderResult;

  /** Who ran the test — admin ref or `release` / `monday`, never a member. */
  @Prop({ type: String, required: true })
  runner: string;

  @Prop({ type: String, required: false })
  note?: string;
}

export const TestOrderLogSchema = SchemaFactory.createForClass(TestOrderLog);

TestOrderLogSchema.index(
  { occurred_at: -1 },
  { name: TEST_ORDER_LOG_TIME_INDEX },
);
