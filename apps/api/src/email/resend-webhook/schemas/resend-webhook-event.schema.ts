import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Kept 35 days: Resend retries for about 28 hours, and slice 3.3 reads 30. */
const RESEND_WEBHOOK_EVENT_TTL_SECONDS = 35 * 24 * 60 * 60;

/**
 * One row per verified Resend webhook event for a tracked email outcome
 * (#5724 slice 3.1). It is what makes a replay idempotent and what counts the
 * events no ledger row matched.
 *
 * - `webhook_id` is the `svix-id` header, which stays the same each time the
 *   same message is sent again (Svix: "the same when the same webhook is being
 *   resent, e.g. due to a previous failure"), so the unique index lets each
 *   event be applied once.
 * - `outcome: 'unmatched'` rows are the count of events whose message id is on
 *   neither ledger (OTP codes, campaigns, the PDPA export and invites record no
 *   ledger row today). Their tags still say which email they were.
 * - Nothing here is personal: no address, subject or provider message text.
 *
 * `autoIndex: false`, the repo rule for a new collection: the webhook builds
 * these indexes before its first write (`ResendWebhookService.ensureIndexes`),
 * so a deploy builds nothing.
 */
@Schema({
  collection: 'resend_webhook_events',
  timestamps: true,
  autoIndex: false,
})
export class ResendWebhookEvent {
  @Prop({ type: String, required: true })
  webhook_id: string;

  @Prop({ type: String, required: true })
  event_type: string;

  /** Resend's `email_id`; absent when the event carried none. */
  @Prop({ type: String, required: false })
  provider_message_id?: string;

  @Prop({ type: Date, required: true })
  occurred_at: Date;

  @Prop({
    type: String,
    required: true,
    enum: ['notification', 'ops_alert', 'unmatched'],
  })
  outcome: 'notification' | 'ops_alert' | 'unmatched';

  @Prop({ type: String, required: false })
  tag_event?: string;

  @Prop({ type: String, required: false })
  tag_category?: string;
}

export const ResendWebhookEventSchema =
  SchemaFactory.createForClass(ResendWebhookEvent);

ResendWebhookEventSchema.index({ webhook_id: 1 }, { unique: true });

ResendWebhookEventSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: RESEND_WEBHOOK_EVENT_TTL_SECONDS },
);
