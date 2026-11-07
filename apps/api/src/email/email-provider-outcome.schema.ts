import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * What Resend said about one sent email after the send (#5724 slice 3.1).
 *
 * Written only by `POST /webhooks/resend`, onto the ledger row whose
 * `provider_message_id` is the event's `email_id`, on both email ledgers
 * (`notificationdeliveries` and `opsalertdeliveries`). The row's own `status`
 * stays our transport outcome (`claimed`, `sent`, `failed`); this records
 * Resend's, so the two never overwrite each other.
 *
 * One time per outcome, the FIRST time it happened (`$min`), because an email
 * can be delivered and later complained about, Resend may send an event more
 * than once, and events can arrive out of order. Counting rows with a time
 * set gives the delivered, bounce and complaint numbers slice 3.3 shows.
 *
 * Nothing here can hold an address: the bounce message, the SMTP diagnostic
 * code, the suppression message and the recipient list are never read, and a
 * type or reason is kept only when it is a plain word (see
 * `resend-webhook-event.ts`).
 */
@Schema({ _id: false })
export class EmailProviderOutcome {
  @Prop({ type: Date, required: false })
  delivered_at?: Date;

  @Prop({ type: Date, required: false })
  delivery_delayed_at?: Date;

  @Prop({ type: Date, required: false })
  bounced_at?: Date;

  /** Resend's bounce `type`, for example `Permanent` (slice 3.2 reads it). */
  @Prop({ type: String, required: false })
  bounce_type?: string;

  /** Resend's bounce `subType`, for example `General` or `Suppressed`. */
  @Prop({ type: String, required: false })
  bounce_sub_type?: string;

  @Prop({ type: Date, required: false })
  complained_at?: Date;

  /** Resend could not send it at all (`email.failed`), after it accepted it. */
  @Prop({ type: Date, required: false })
  failed_at?: Date;

  @Prop({ type: String, required: false })
  failed_reason?: string;

  /** Resend did not send it because the address is on its suppression list. */
  @Prop({ type: Date, required: false })
  suppressed_at?: Date;

  @Prop({ type: String, required: false })
  suppressed_type?: string;
}

export const EmailProviderOutcomeSchema =
  SchemaFactory.createForClass(EmailProviderOutcome);

/**
 * The webhook's lookup on both ledgers. Not declared on either schema: both
 * build their declared indexes at deploy (autoIndex is on for them), and the
 * repo rule is that a deploy never builds a new index. The webhook builds this
 * one itself, once per process, before its first write, and answers 503 until
 * it exists (`ResendWebhookService.ensureIndexes`). Sparse, because only sent
 * email and push rows carry a provider id. The name is MongoDB's default,
 * `provider_message_id_1`. Nothing in the API calls `syncIndexes` on these
 * models; one that did would drop this index, and the webhook would build it
 * again at the first event a new process receives.
 */
export const PROVIDER_MESSAGE_ID_INDEX = {
  keys: { provider_message_id: 1 },
  options: { sparse: true },
} as const;
