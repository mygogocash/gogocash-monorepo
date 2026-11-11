import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type InvolveTrackingLivenessRunKind =
  'catalog_probe' | 'relink_scan' | 'catalog_sync';

export type InvolveTrackingLivenessRunStatus =
  'queued' | 'running' | 'succeeded' | 'failed';

export type InvolveTrackingLivenessRunDocument =
  HydratedDocument<InvolveTrackingLivenessRun>;

@Schema({
  collection: 'involve_tracking_liveness_runs',
  timestamps: true,
  autoIndex: false,
})
export class InvolveTrackingLivenessRun {
  @Prop({
    type: String,
    required: true,
    enum: ['catalog_probe', 'relink_scan', 'catalog_sync'],
  })
  kind: InvolveTrackingLivenessRunKind;

  @Prop({
    type: String,
    required: true,
    enum: ['queued', 'running', 'succeeded', 'failed'],
  })
  status: InvolveTrackingLivenessRunStatus;

  @Prop({ type: Number, default: 0 })
  total: number;

  @Prop({ type: Number, default: 0 })
  completed: number;

  @Prop({ type: Object, default: {} })
  counts: Record<string, number>;

  @Prop({ type: String, default: null })
  error_code: string | null;

  @Prop({ type: Date, default: null })
  started_at: Date | null;

  @Prop({ type: Date, default: null })
  finished_at: Date | null;

  @Prop({ type: String, enum: ['admin', 'system'], required: true })
  actor_type: 'admin' | 'system';

  @Prop({ type: String, default: '' })
  actor_id: string;

  @Prop({ type: String, default: '' })
  actor_label: string;

  /** `'all'` for HQ; ISO-2 list for country/region; empty array matches nothing. */
  @Prop({ type: MongooseSchema.Types.Mixed, required: true })
  country_set: 'all' | string[];

  @Prop({ type: Date, default: null })
  progressed_at: Date | null;
}

export const InvolveTrackingLivenessRunSchema = SchemaFactory.createForClass(
  InvolveTrackingLivenessRun,
);

export const INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX =
  'involve_tracking_liveness_kind_inflight_unique';

InvolveTrackingLivenessRunSchema.index(
  { kind: 1 },
  {
    name: INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX,
    unique: true,
    partialFilterExpression: {
      status: { $in: ['queued', 'running'] },
    },
  },
);

InvolveTrackingLivenessRunSchema.index(
  { finished_at: 1 },
  {
    name: 'involve_tracking_liveness_finished_ttl',
    expireAfterSeconds: 30 * 24 * 60 * 60,
    sparse: true,
  },
);
