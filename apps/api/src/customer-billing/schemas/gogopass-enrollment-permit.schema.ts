import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type GoGoPassEnrollmentPermitDocument =
  HydratedDocument<GoGoPassEnrollmentPermit>;

export type GoGoPassEnrollmentPermitStatus =
  'available' | 'reserved' | 'purchase_started' | 'activated';

export type GoGoPassPermitReconciliationEvent = {
  action: 'released_after_provider_inactive' | 'released_on_account_purge';
  at: Date;
  eligible_after?: Date;
  inactive_observations?: number;
  provider_status?: string;
};

@Schema({
  autoIndex: false,
  collection: 'gogopass_enrollment_permits',
  timestamps: true,
})
export class GoGoPassEnrollmentPermit {
  @Prop({ type: Number, required: true, min: 1, max: 100 })
  slot: number;

  @Prop({
    type: String,
    enum: ['available', 'reserved', 'purchase_started', 'activated'],
    required: true,
    default: 'available',
  })
  status: GoGoPassEnrollmentPermitStatus;

  @Prop({ type: Types.ObjectId, ref: 'User', required: false })
  user_id?: Types.ObjectId;

  @Prop({ type: String, required: false, trim: true, lowercase: true })
  app_user_id?: string;

  @Prop({ type: Date, required: false })
  reserved_until?: Date;

  @Prop({ type: String, required: false, trim: true, lowercase: true })
  reservation_attempt_id?: string;

  @Prop({ type: Date, required: false })
  activated_at?: Date;

  @Prop({ type: Date, required: false })
  purchase_started_at?: Date;

  @Prop({ type: Number, required: false, min: 0 })
  provider_inactive_observations?: number;

  @Prop({ type: Date, required: false })
  last_provider_inactive_at?: Date;

  @Prop({ type: String, required: false, trim: true })
  last_provider_status?: string;

  @Prop({ type: [Object], required: false, default: [] })
  reconciliation_history?: GoGoPassPermitReconciliationEvent[];
}

export const GoGoPassEnrollmentPermitSchema = SchemaFactory.createForClass(
  GoGoPassEnrollmentPermit,
);

GoGoPassEnrollmentPermitSchema.index(
  { slot: 1 },
  { name: 'uniq_gogopass_permit_slot', unique: true },
);
GoGoPassEnrollmentPermitSchema.index(
  { user_id: 1 },
  {
    name: 'uniq_gogopass_permit_user',
    partialFilterExpression: {
      user_id: { $type: 'objectId' },
    },
    unique: true,
  },
);
GoGoPassEnrollmentPermitSchema.index(
  { app_user_id: 1 },
  {
    name: 'uniq_gogopass_permit_app_user',
    partialFilterExpression: {
      app_user_id: { $type: 'string', $gt: '' },
    },
    unique: true,
  },
);
GoGoPassEnrollmentPermitSchema.index(
  { status: 1, reserved_until: 1 },
  { name: 'gogopass_permit_status_expiry' },
);
GoGoPassEnrollmentPermitSchema.index(
  { status: 1, purchase_started_at: 1, _id: 1 },
  { name: 'gogopass_purchase_started_reconciliation' },
);
