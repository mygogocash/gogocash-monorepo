import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import type { EmailProviderErrorKind } from '../../email/email-delivery-error';

export type CampaignRecipientDocument = HydratedDocument<CampaignRecipient>;

/**
 * The idempotency ledger for campaign fan-out: ONE row per (campaign, member).
 *
 * This is the same discipline as `NotificationDelivery.idempotency_key` on the
 * email path, and it exists for the same reason: the claim is taken BEFORE the
 * send and is NEVER released. A campaign that fails to reach a member is a
 * missing notification; a campaign that reaches them twice is thousands of
 * duplicate pushes that cannot be recalled. The asymmetry decides the design.
 *
 * The unique index is what makes every duplication path safe at once:
 *
 *  - a re-leased batch whose lease expired mid-flight re-claims nothing;
 *  - a replayed consumer over the same cursor page re-claims nothing;
 *  - a second send attempt of the same campaign (a double-click that somehow got
 *    past the status transition) re-claims nothing, because the key deliberately
 *    EXCLUDES `send_token`.
 *
 * `send_token` is stored for audit — which attempt won the claim — but is not
 * part of the key, so it cannot be used to send the same campaign twice.
 */
@Schema({
  timestamps: false,
  collection: 'campaign_recipients',
  autoIndex: false,
  autoCreate: false,
})
export class CampaignRecipient {
  @Prop({ type: Types.ObjectId, required: true, immutable: true })
  campaign_id: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true, immutable: true, ref: 'User' })
  user_id: Types.ObjectId;

  /** The send attempt that claimed this member. Audit only, never a key part. */
  @Prop({ type: String, required: true, immutable: true })
  send_token: string;

  @Prop({ type: Date, required: true, default: () => new Date() })
  claimed_at: Date;

  /**
   * Transport outcome for this member. Data, not an error.
   *  - `PushDispatchSummary.status` when a push was attempted;
   *  - `'sent'` once a campaign email went out (overrides the push value);
   *  - `'in_app'` when the "GoGoCash updates" feed item was the only
   *    delivery — never `'sent'`, because a feed item is not a push;
   *  - `'skipped'` otherwise.
   */
  @Prop({ type: String, required: false })
  dispatch_status?: string;

  /**
   * `PushDispatchSummary.status`, set only when a push was attempted. The
   * channel usage ledger counts `updates.push_sent` from this field alone
   * (`sent` / `partial`), so email and feed deliveries never read as pushes.
   * Expand-only: rows written before it existed have no value.
   */
  @Prop({ type: String, required: false })
  push_status?: string;

  /**
   * #5722 review round 1: why this member's campaign email was not sent, as
   * one plain word (`rate_limited`, `network`, `rejected`, ...; see
   * `EmailProviderErrorKind`). Set only when an email was attempted and
   * failed; absent on every other row and on rows written before it existed.
   * Expand-only.
   */
  @Prop({ type: String, required: false })
  email_error_kind?: EmailProviderErrorKind;
}

export const CampaignRecipientSchema =
  SchemaFactory.createForClass(CampaignRecipient);

// LOAD-BEARING, and the whole point of the collection.
CampaignRecipientSchema.index(
  { campaign_id: 1, user_id: 1 },
  { name: 'uniq_campaign_recipient', unique: true },
);
