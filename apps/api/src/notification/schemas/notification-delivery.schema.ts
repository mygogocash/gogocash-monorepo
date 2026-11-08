import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import type { EmailProviderErrorKind } from '../../email/email-delivery-error';
import type { EmailUndeliverableReason } from '../../email/email-undeliverable';
import {
  EmailProviderOutcome,
  EmailProviderOutcomeSchema,
} from '../../email/email-provider-outcome.schema';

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
 *
 * One channel here does not send anything. `in_app` rows back the member's
 * Activity screen: same per-occurrence claim, same fence, but no provider, no
 * cost, and no opt-in — so they are written whatever the member's email and push
 * preferences say, and they are `sent` the moment they exist. They are also the
 * only rows that carry `vars`, because a list has to re-render the sentence the
 * email said, months later, in whatever language the member is reading today.
 */
/**
 * The render inputs for one occurrence — a stored copy of `NotificationEventVars`.
 *
 * Every field is an explicit `@Prop` rather than a loose `type: Object`, so
 * Mongoose strips anything a future caller adds that this list does not name.
 * That is the point: these values are replayed into the copy catalog and shown
 * back to the member, so the set of things that can reach a member's screen is
 * fixed here rather than by whatever a call site happens to pass.
 *
 * Each is a PRE-FORMATTED string owned by the caller that owns the money — the
 * same contract `NotificationEventVars` states. Nothing here is re-rounded,
 * re-symbolled or translated on the way back out.
 */
@Schema({ _id: false })
export class NotificationDeliveryVars {
  @Prop({ type: String, required: false })
  amount?: string;

  @Prop({ type: String, required: false })
  currency?: string;

  @Prop({ type: String, required: false })
  merchant?: string;

  @Prop({ type: String, required: false })
  method?: string;

  @Prop({ type: String, required: false })
  reference?: string;

  @Prop({ type: String, required: false })
  points?: string;

  @Prop({ type: String, required: false })
  questName?: string;

  /**
   * Member-facing wording only. `withdraw.service.ts` is explicit that the
   * internal `flag_reason` must never be passed here — "on_chain_record_failed"
   * is an operator string, and storing it would put it on the member's screen.
   */
  @Prop({ type: String, required: false })
  reason?: string;

  @Prop({ type: String, required: false })
  occurredAt?: string;

  @Prop({ type: String, required: false })
  detail?: string;

  /**
   * The `referral.friend_joined` copy selector (#3101). Stored so the Activity
   * row repeats the sentence the push, LINE message and email carried; without
   * it the row would re-render as the version that promises nothing.
   */
  @Prop({ type: String, required: false })
  inviterReward?: string;

  /**
   * The payout-details deadline as an ISO instant (#3473). Kept as stored so an
   * Activity row re-renders the date in the reader's own locale, the same way
   * the email did. The one value here that is not pre-formatted.
   */
  @Prop({ type: String, required: false })
  dueAt?: string;

  /**
   * The `cashback.tracked` copy selector (#3107 paid-only). Stored so the
   * Activity row repeats the sentence the email and LINE message carried;
   * without it the row would re-render with today's "once the store confirms".
   */
  @Prop({ type: String, required: false })
  withdrawableWhen?: string;
}

export const NotificationDeliveryVarsSchema = SchemaFactory.createForClass(
  NotificationDeliveryVars,
);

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

  /**
   * `skipped` (#5724 slice 3.2): an email row written instead of a claim when
   * the member's address is marked undeliverable; nothing was sent, and
   * `skip_reason` says why.
   */
  @Prop({ type: String, required: true, default: 'claimed' })
  status: 'claimed' | 'sent' | 'failed' | 'skipped';

  /**
   * #5724 slice 3.2: why a `skipped` email row was not sent. `undeliverable`:
   * the member's address had a hard bounce or a complaint
   * (`undeliverable_reason`). Its key is the occurrence's key plus
   * `:undeliverable`, so the occurrence's own claim stays free and a retry
   * after the mark is cleared still sends.
   */
  @Prop({ type: String, required: false })
  skip_reason?: 'undeliverable';

  /** `hard_bounce` or `complaint`, on an `undeliverable` skip. */
  @Prop({ type: String, required: false })
  undeliverable_reason?: EmailUndeliverableReason;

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

  /**
   * Set on `in_app` rows so the Activity screen can re-render the copy.
   *
   * Optional, and permanently so: rows written before this field existed have no
   * `vars`, and the copy catalog already renders every event from an empty vars
   * object without throwing ("your balance", "a partner store"). A legacy row
   * therefore degrades to a vaguer sentence rather than to a blank one.
   */
  @Prop({ type: NotificationDeliveryVarsSchema, required: false })
  vars?: NotificationDeliveryVars;

  /**
   * #5724 slice 3.1: what Resend said after the send (delivered, delayed,
   * bounced, complained, failed, suppressed), from `POST /webhooks/resend`.
   * Email rows only; absent until the first event for this message arrives.
   */
  @Prop({ type: EmailProviderOutcomeSchema, required: false })
  provider_outcome?: EmailProviderOutcome;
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

/**
 * The Activity read: one member's `in_app` rows, newest first.
 *
 * Distinct from the index above because the channel has to be IN the index —
 * `in_app` is a minority of a member's rows once email and push are both on, and
 * a channel filter applied after an index scan would read every row the member
 * has ever been sent to return one page of the ones they can see.
 */
NotificationDeliverySchema.index({ user_id: 1, channel: 1, createdAt: -1 });
