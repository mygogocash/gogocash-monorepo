import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type NotificationDeliveryDocument =
  HydratedDocument<NotificationDelivery>;

/**
 * Outbound-notification ledger, and the idempotency fence for sends.
 *
 * Same pattern as `Point.idempotency_key` (partial unique index on a durable
 * business-effect identity): the row is inserted BEFORE the provider call, so a
 * retried or concurrently-processed occurrence loses the insert (E11000) and
 * skips the send instead of emailing a member twice about the same withdrawal.
 *
 * The claim is deliberately never released on provider failure: for money
 * notifications a duplicate email is worse than a missing one, so a failed send
 * is recorded as `failed` and left claimed rather than re-queued.
 */
@Schema({ timestamps: true, collection: 'notificationdeliveries' })
export class NotificationDelivery {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: String, required: true })
  event_key: string;

  @Prop({ type: String, required: true })
  channel: string;

  /** `${event_key}:${channel}:${occurrenceId}` — deterministic, not per-retry. */
  @Prop({ type: String, required: true })
  idempotency_key: string;

  @Prop({ type: String, required: true, default: 'claimed' })
  status: 'claimed' | 'sent' | 'failed';

  @Prop({ type: String, required: false })
  provider_message_id?: string;

  @Prop({ type: Date, required: false })
  sent_at?: Date;
}

export const NotificationDeliverySchema =
  SchemaFactory.createForClass(NotificationDelivery);

NotificationDeliverySchema.index(
  { idempotency_key: 1 },
  {
    name: 'uniq_notification_delivery_idempotency_key',
    unique: true,
    partialFilterExpression: {
      idempotency_key: { $type: 'string', $gt: '' },
    },
  },
);

NotificationDeliverySchema.index({ user_id: 1, createdAt: -1 });
