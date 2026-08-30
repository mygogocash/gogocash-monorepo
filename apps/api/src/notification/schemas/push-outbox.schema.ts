import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type PushOutboxStatus =
  'retryable' | 'leased' | 'completed' | 'quarantined';

export type PushOutboxDocument = HydratedDocument<PushOutbox>;

/**
 * Deferred retry for ONE push to ONE device.
 *
 * WHY A SEPARATE COLLECTION
 *
 * The email path claims `NotificationDelivery.idempotency_key` before the
 * provider call and NEVER releases it, because a duplicate money email is worse
 * than a missing one. Push needs bounded retry, and the one change that must
 * not be made is to weaken that claim into something releasable. So retry state
 * lives here instead: its own row, its own `attempts` counter, its own
 * `retryable` status. Email behaviour is untouched, and dropping this entire
 * collection would degrade push without endangering email.
 *
 * Rows are per DEVICE, not per member: a member's phone can be rate-limited
 * while their laptop received the notification first time, and retrying the
 * member would notify them twice.
 *
 * WHAT IS NOT STORED
 *
 * No push token and no subscription. The row references `device_id` and the
 * consumer re-reads the device at drain time. That keeps the bearer credential
 * in exactly one collection, and it makes pruning authoritative: if the device
 * was deleted between the failure and the retry, the retry finds nothing and
 * stops instead of resurrecting a dead address.
 *
 * `payload` is the copy ALREADY rendered by `renderNotificationCopy` in the
 * device's locale. The consumer must not re-render or re-translate it — a retry
 * that says something different from the original send is a new message, not a
 * retry.
 */
@Schema({
  timestamps: true,
  collection: 'push_outbox',
  autoIndex: false,
  autoCreate: false,
})
export class PushOutbox {
  @Prop({ type: Types.ObjectId, required: true, immutable: true, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, immutable: true })
  device_id: Types.ObjectId;

  @Prop({ type: String, required: true, immutable: true })
  transport: string;

  /**
   * `${event}:push:${occurrenceId}:${deviceId}` — the occurrence plus the
   * device, so two dispatches of the same occurrence produce one retry row per
   * device rather than a growing pile.
   */
  @Prop({ type: String, required: true, immutable: true })
  idempotency_key: string;

  /** Rendered `PushNotificationPayload`: title, body, optional path and data. */
  @Prop({ type: MongooseSchema.Types.Mixed, required: true, immutable: true })
  payload: Record<string, unknown>;

  @Prop({ type: String, required: true, immutable: true })
  locale: string;

  @Prop({
    type: String,
    required: true,
    default: 'retryable',
    enum: ['retryable', 'leased', 'completed', 'quarantined'],
  })
  status: PushOutboxStatus;

  /** Attempts made INCLUDING the original inline send that created this row. */
  @Prop({ type: Number, required: true, default: 1, min: 0 })
  attempts: number;

  @Prop({ type: String, required: false })
  lease_token?: string;

  @Prop({ type: Date, required: false })
  lease_expires_at?: Date;

  @Prop({ type: Date, required: true, default: () => new Date() })
  available_at: Date;

  @Prop({ type: Date, required: false })
  completed_at?: Date;

  /** Coarse, non-secret failure bucket: `rate_limited`, `http_503`, ... */
  @Prop({ type: String, required: false })
  error_class?: string;
}

export const PushOutboxSchema = SchemaFactory.createForClass(PushOutbox);

PushOutboxSchema.index(
  { idempotency_key: 1 },
  { name: 'uniq_push_outbox_idempotency_key', unique: true },
);

PushOutboxSchema.index(
  { status: 1, available_at: 1, lease_expires_at: 1, createdAt: 1 },
  { name: 'push_outbox_dispatch' },
);

PushOutboxSchema.index(
  { status: 1, completed_at: 1 },
  { name: 'push_outbox_retention' },
);
