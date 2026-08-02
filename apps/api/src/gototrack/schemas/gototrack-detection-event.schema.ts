import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type GototrackDetectionEventDocument =
  HydratedDocument<GototrackDetectionEvent>;

@Schema({ timestamps: true, collection: 'gogosense_detection_events' })
export class GototrackDetectionEvent {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  detection_method: string;

  @Prop({ required: false, index: true })
  merchant_id?: string;

  @Prop({ required: false })
  merchant_name?: string;

  @Prop({ required: false })
  brand_slug?: string;

  @Prop({ required: false, type: Number })
  offer_id?: number;

  @Prop({ required: false, type: Number })
  network_merchant_id?: number;

  @Prop({ required: false })
  cashback_rate?: string;

  @Prop({ required: false, type: Number })
  confidence_score?: number;

  @Prop({ default: false })
  matched: boolean;

  @Prop({ required: false })
  package_name?: string;

  @Prop({ required: false })
  url?: string;

  @Prop({ required: false })
  notification_text?: string;

  @Prop({ required: false })
  screenshot_job_id?: string;

  @Prop({ required: true })
  observed_at: Date;

  @Prop({ required: true })
  platform: string;

  @Prop({ required: false })
  app_version?: string;

  @Prop({ required: true })
  recommended_action: string;

  /**
   * #973 — deletion point for this row, stamped at write time from
   * `observed_at`. Drives the TTL index below.
   */
  @Prop({ required: true, type: Date })
  expires_at: Date;
}

/**
 * #973 — how long a detection event may live.
 *
 * Derived from terms the product already discloses rather than picked: the
 * customer shop page states tracking "within 30 day" then confirm "within 30
 * day", so a purchase's cashback is not final for 60 days. 90 days is that
 * disclosed window plus 30 days of slack for a Missing Order dispute raised at
 * the very end of it — which is what "supports reconciliation, and no longer"
 * resolves to here.
 *
 * Shortening this is safe; lengthening it needs a reconciliation reason, which
 * is why gototrack-detection-event.schema.spec.ts asserts a bound and not just
 * the literal.
 */
export const GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS = 90;

export const GototrackDetectionEventSchema = SchemaFactory.createForClass(
  GototrackDetectionEvent,
);

GototrackDetectionEventSchema.index({ user_id: 1, observed_at: -1 });
GototrackDetectionEventSchema.index({ user_id: 1, merchant_id: 1 });

/**
 * Mongo sweeps this roughly once a minute and only once the date has passed, so
 * the deadline is the earliest possible deletion rather than a guarantee the row
 * is already gone. `MongooseModule.forRoot` leaves `autoIndex` at its default,
 * so this index builds on connect — no migration step, and none of the
 * `assertReady` deploy-ordering hazard that the `autoIndex: false`
 * quest-task-engine schemas carry.
 */
GototrackDetectionEventSchema.index(
  { expires_at: 1 },
  { name: 'ttl_gototrack_detection_event', expireAfterSeconds: 0 },
);
