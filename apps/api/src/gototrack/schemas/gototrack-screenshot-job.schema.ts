import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type GototrackScreenshotJobDocument =
  HydratedDocument<GototrackScreenshotJob>;

@Schema({ timestamps: true, collection: 'gogosense_screenshot_jobs' })
export class GototrackScreenshotJob {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ type: String, default: 'pending' })
  status: 'pending' | 'processing' | 'matched' | 'manual_review' | 'failed';

  @Prop({ required: false })
  upload_url?: string;

  @Prop({ required: false })
  extracted_text?: string;

  @Prop({ required: false })
  merchant_id?: string;

  @Prop({ required: false, type: Number })
  confidence_score?: number;

  /**
   * #2215 — deletion point for this job, stamped at write time. Drives the TTL
   * index below, so it carries no prop-level `index: true`: a second index over
   * the same { expires_at: 1 } key pattern under a generated name is an
   * IndexOptionsConflict at autoIndex build time, which would leave the TTL
   * uncreated and the sweep silently dead.
   */
  @Prop({ required: true, type: Date })
  expires_at: Date;
}

/**
 * #2215 — screenshot jobs carry OCR'd purchase-screenshot text and an upload
 * URL, the most sensitive short-lived GoGoTrack data. Keep in step with the TTL
 * index below; `gototrack.service.ts` derives its write-time deadline from this.
 */
export const GOTOTRACK_SCREENSHOT_JOB_RETENTION_HOURS = 24;

export const GototrackScreenshotJobSchema = SchemaFactory.createForClass(
  GototrackScreenshotJob,
);

GototrackScreenshotJobSchema.index({ user_id: 1, createdAt: -1 });
GototrackScreenshotJobSchema.index({ user_id: 1, expires_at: 1 });

/**
 * #2215 — `expires_at` was previously only a query index. `getScreenshotJob`
 * filters on it, so expired jobs were invisible to the API, but nothing ever
 * deleted them: the collection grew without bound while the compliance note
 * claimed GoGoTrack data expires. Invisible is not deleted.
 *
 * Mongo sweeps roughly once a minute and only once the date has passed, so the
 * deadline is the earliest possible deletion rather than a guarantee the row is
 * already gone. This schema leaves `autoIndex` at its default, so the index
 * builds on connect with no migration step — same posture as
 * `gototrack-detection-event.schema.ts`.
 */
GototrackScreenshotJobSchema.index(
  { expires_at: 1 },
  { name: 'ttl_gototrack_screenshot_job', expireAfterSeconds: 0 },
);
