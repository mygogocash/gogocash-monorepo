import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ExpoPushReceiptStatus =
  'pending' | 'leased' | 'retryable' | 'completed' | 'quarantined';

export type ExpoPushReceiptDocument = HydratedDocument<ExpoPushReceipt>;

/**
 * Minimal evidence needed to reconcile one Expo ticket.
 *
 * Tokens and payloads deliberately stay out: `device_id` re-resolves the
 * installation, and `receipt_id` is the only value Expo needs for lookup.
 */
@Schema({
  timestamps: true,
  collection: 'expo_push_receipts',
  autoIndex: false,
  autoCreate: false,
})
export class ExpoPushReceipt {
  @Prop({ type: String, required: true, immutable: true })
  receipt_id: string;

  @Prop({ type: Types.ObjectId, required: true, immutable: true })
  device_id: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    default: 'pending',
    enum: ['pending', 'leased', 'retryable', 'completed', 'quarantined'],
  })
  status: ExpoPushReceiptStatus;

  @Prop({ type: Number, required: true, default: 0, min: 0 })
  attempts: number;

  @Prop({ type: Date, required: true })
  available_at: Date;

  @Prop({ type: String, required: false })
  lease_token?: string;

  @Prop({ type: Date, required: false })
  lease_expires_at?: Date;

  @Prop({ type: Date, required: false })
  completed_at?: Date;

  @Prop({ type: String, required: false })
  error_class?: string;
}

export const ExpoPushReceiptSchema =
  SchemaFactory.createForClass(ExpoPushReceipt);

ExpoPushReceiptSchema.index(
  { receipt_id: 1 },
  { name: 'uniq_expo_push_receipt_id', unique: true },
);
ExpoPushReceiptSchema.index(
  { status: 1, available_at: 1, lease_expires_at: 1 },
  { name: 'expo_push_receipt_reconcile' },
);
ExpoPushReceiptSchema.index(
  { status: 1, completed_at: 1 },
  { name: 'expo_push_receipt_retention' },
);
