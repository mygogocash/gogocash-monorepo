import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  ADMIN_V2_ACTIVITY_VIA,
  type AdminV2ActivityVia,
} from '@gogocash/contracts';

export type AdminActivityEventDocument = HydratedDocument<AdminActivityEvent>;

export const ADMIN_ACTIVITY_ACTOR_TYPES = [
  'admin',
  'customer',
  'system',
] as const;
export type AdminActivityActorType =
  (typeof ADMIN_ACTIVITY_ACTOR_TYPES)[number];

@Schema({ collection: 'admin_activity_events', timestamps: false })
export class AdminActivityEvent {
  @Prop({ type: Date, required: true, index: true })
  occurred_at!: Date;

  @Prop({
    type: String,
    required: true,
    enum: ADMIN_ACTIVITY_ACTOR_TYPES,
    index: true,
  })
  actor_type!: AdminActivityActorType;

  @Prop({ type: String, required: false, index: true })
  actor_id?: string;

  @Prop({ type: String, required: false })
  actor_label?: string;

  @Prop({ type: String, required: true, index: true })
  action!: string;

  @Prop({ type: String, required: true, index: true })
  entity_type!: string;

  @Prop({ type: String, required: false, index: true })
  entity_id?: string;

  @Prop({ type: String, required: true })
  summary!: string;

  @Prop({ type: Object, required: false, default: {} })
  metadata?: Record<string, unknown>;

  /**
   * `read` on access-log rows so Platform Activity can exclude them.
   * Mutation rows omit the field (treated as write).
   */
  @Prop({ type: String, required: false, enum: ['read', 'write'] })
  access_kind?: 'read' | 'write';

  /**
   * #5706 S17: `webmcp` on a read the admin's in-page browser agent made.
   * Unset on a page's read, on every change and on rows written before.
   * Attribution only; nothing filters or authorises on it.
   */
  @Prop({ type: String, required: false, enum: [...ADMIN_V2_ACTIVITY_VIA] })
  via?: AdminV2ActivityVia;

  /**
   * TTL deadline for read events only. Mutation rows leave this unset so
   * Mongo's TTL sweeper never touches the forensic mutation log.
   */
  @Prop({ type: Date, required: false })
  expire_at?: Date;
}

export const AdminActivityEventSchema =
  SchemaFactory.createForClass(AdminActivityEvent);

AdminActivityEventSchema.index({ occurred_at: -1 });
AdminActivityEventSchema.index({ actor_id: 1, occurred_at: -1 });
AdminActivityEventSchema.index({
  entity_type: 1,
  entity_id: 1,
  occurred_at: -1,
});
AdminActivityEventSchema.index({ action: 1, occurred_at: -1 });
AdminActivityEventSchema.index({ access_kind: 1, occurred_at: -1 });
AdminActivityEventSchema.index({
  'metadata.subject_ids': 1,
  occurred_at: -1,
});
AdminActivityEventSchema.index({
  'metadata.brand_id': 1,
  occurred_at: -1,
});
AdminActivityEventSchema.index(
  { expire_at: 1 },
  {
    name: 'ttl_admin_activity_read_event',
    expireAfterSeconds: 0,
    sparse: true,
  },
);
