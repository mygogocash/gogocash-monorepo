import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import type { EmailProviderErrorKind } from '../../email/email-delivery-error';
import {
  EmailProviderOutcome,
  EmailProviderOutcomeSchema,
} from '../../email/email-provider-outcome.schema';

export type OpsAlertDeliveryDocument = HydratedDocument<OpsAlertDelivery>;

/**
 * Ops-alert ledger, and the idempotency fence for internal alert sends.
 *
 * Mirrors `NotificationDelivery` (claim-before-send on a partial unique index)
 * but is a SEPARATE collection, because that schema's `user_id` is
 * `required: true, ref: 'User'` and backs a `{user_id, createdAt}` index. Today
 * every row there provably answers "did we email THIS member about X"; relaxing
 * the field to hold null for ops rows would destroy that property and force
 * every future consumer to special-case it.
 *
 * `recipient` is stored so the ledger is auditable after `OPS_ALERT_EMAIL`
 * changes — otherwise a past send cannot be attributed to a mailbox. It is an
 * internal distribution address, never member PII.
 *
 * As with the member ledger, the claim is deliberately never released on
 * provider failure: a duplicate money alert is worse than a missing one, so a
 * failed send is recorded as `failed` and left claimed for manual replay.
 */
@Schema({ timestamps: true, collection: 'opsalertdeliveries' })
export class OpsAlertDelivery {
  @Prop({ type: String, required: true })
  event_key: string;

  /** The resolved ops mailbox at send time. Internal address, not member data. */
  @Prop({ type: String, required: true })
  recipient: string;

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

  /**
   * #5722 slice 1.3: why a `failed` email row was not sent, as one plain word
   * (`rate_limited`, `provider_error`, `network`, `rejected`, ...; see
   * `EmailProviderErrorKind`). Written with `status: 'failed'` after the
   * transport's own retries; absent on every other row and on rows written
   * before this field existed.
   */
  @Prop({ type: String, required: false })
  provider_error_kind?: EmailProviderErrorKind;

  /** Number of subject records for batched alerts; absent for single-subject ones. */
  @Prop({ type: Number, required: false })
  batch_size?: number;

  /**
   * #5724 slice 3.1: what Resend said after the send, from `POST
   * /webhooks/resend`. One message per alert, so a bounce from any one of
   * its recipients marks the row.
   */
  @Prop({ type: EmailProviderOutcomeSchema, required: false })
  provider_outcome?: EmailProviderOutcome;
}

export const OpsAlertDeliverySchema =
  SchemaFactory.createForClass(OpsAlertDelivery);

OpsAlertDeliverySchema.index(
  { idempotency_key: 1 },
  {
    name: 'uniq_ops_alert_delivery_idempotency_key',
    unique: true,
    // Partial, matching the member ledger: a row written without a key must not
    // collide with every other keyless row on the unique index.
    partialFilterExpression: {
      idempotency_key: { $type: 'string', $gt: '' },
    },
  },
);

OpsAlertDeliverySchema.index({ event_key: 1, createdAt: -1 });
