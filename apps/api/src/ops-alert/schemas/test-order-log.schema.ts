import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  TAP_CLIENT_PLATFORMS,
  TAP_CLIENT_VERSION_MAX_LENGTH,
  TAP_CLIENT_VERSION_PATTERN,
  type TapClientPlatform,
} from 'src/tracking-tap/tap-client';

/**
 * #3133 B4 — admin test-order log hook (API/worker only).
 *
 * Real end-to-end test orders (every app release and every Monday, Android and
 * iPhone, top shops) need a durable row: who, when, phone, app version, shop,
 * result. The admin screen is still in design (#3127); this collection and
 * writer are the code-only hook so those runs have somewhere to land.
 *
 * PDPA: admin actor is a masked ref, never email. No member destination URL.
 */
export const TEST_ORDER_LOG_COLLECTION = 'test_order_logs';

export const TEST_ORDER_LOG_RESULTS = [
  'pass',
  'fail',
  'blocked',
  'skipped',
] as const;
export type TestOrderLogResult = (typeof TEST_ORDER_LOG_RESULTS)[number];

export type TestOrderLogDocument = HydratedDocument<TestOrderLog>;

@Schema({
  collection: TEST_ORDER_LOG_COLLECTION,
  versionKey: false,
  timestamps: true,
})
export class TestOrderLog {
  @Prop({ type: Date, required: true })
  occurred_at: Date;

  /** MASKED admin reference (last 6 hex), never email. */
  @Prop({ type: String, required: false })
  actor_ref?: string;

  @Prop({ type: String, required: true, enum: [...TAP_CLIENT_PLATFORMS] })
  client_platform: TapClientPlatform;

  @Prop({
    type: String,
    required: false,
    maxlength: TAP_CLIENT_VERSION_MAX_LENGTH,
    match: TAP_CLIENT_VERSION_PATTERN,
  })
  client_version?: string;

  @Prop({ type: Number, required: true })
  offer_id: number;

  @Prop({ type: String, required: false })
  shop?: string;

  @Prop({ type: String, required: true })
  partner: string;

  @Prop({ type: String, required: true, enum: [...TEST_ORDER_LOG_RESULTS] })
  result: TestOrderLogResult;

  /** Closed-vocabulary code when result is not pass. */
  @Prop({ type: String, required: false })
  reason?: string;
}

export const TestOrderLogSchema = SchemaFactory.createForClass(TestOrderLog);

TestOrderLogSchema.index(
  { occurred_at: -1 },
  { name: 'test_order_log_time_v1' },
);

TestOrderLogSchema.index(
  { partner: 1, offer_id: 1, occurred_at: -1 },
  { name: 'test_order_log_shop_time_v1' },
);
