import {
  CAMPAIGN_CATEGORIES,
  NOTIFICATION_CAMPAIGN_CHANNELS,
  NOTIFICATION_CAMPAIGN_STATUSES,
} from '@gogocash/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type NotificationCampaignDocument =
  HydratedDocument<NotificationCampaignDoc>;

/** A second admin's send-back note, kept on the draft for the writer (#4232). */
@Schema({ _id: false })
class NotificationCampaignSendBack {
  @Prop({ type: String, required: true, trim: true })
  note: string;

  @Prop({ type: String, required: true })
  by: string;

  @Prop({ type: Date, required: true })
  at: Date;
}

const NotificationCampaignSendBackSchema = SchemaFactory.createForClass(
  NotificationCampaignSendBack,
);

/**
 * One admin-composed push campaign.
 *
 * This is the one surface that can notify every member at once, so the document
 * carries the send-time bookkeeping rather than leaving it implicit:
 *
 *  - `status` is the only thing that authorises fan-out. The consumer re-reads
 *    it every batch, so flipping it to `cancelled` stops an in-flight send.
 *  - `send_token` identifies ONE send attempt. Every `campaign_outbox` job
 *    carries the token it was created under and is discarded if the campaign has
 *    since moved on, so a replayed or lease-expired job from an old attempt can
 *    never resume a campaign an operator has cancelled.
 *  - `recipient_count` is the audience size resolved at send time — the audit
 *    number, not a live count. `dispatched_count` is what the fan-out claimed.
 *
 * `market` is the strict CMS scope (`strict-cms-market`), and it is applied as a
 * HARD audience filter, not a label: a campaign composed on the TH tab cannot
 * reach a VN member even if its audience says otherwise.
 */
@Schema({
  timestamps: true,
  collection: 'notification_campaigns',
  autoIndex: false,
  autoCreate: false,
})
export class NotificationCampaignDoc {
  /** Operator-facing name. Never rendered to a member. */
  @Prop({ type: String, required: true, trim: true })
  name: string;

  /** Uppercase ISO-3166-1 alpha-2 CMS scope, e.g. `TH`. */
  @Prop({ type: String, required: true, uppercase: true, trim: true })
  market: string;

  @Prop({
    type: String,
    required: true,
    default: 'draft',
    enum: [...NOTIFICATION_CAMPAIGN_STATUSES],
  })
  status: string;

  /**
   * Per-locale `{ title, body }`. Partial by design — `en` is the floor and the
   * renderer falls back to it whole-message, so a half-translated notification
   * is impossible.
   */
  @Prop({ type: MongooseSchema.Types.Mixed, required: true, default: {} })
  copy: Record<string, { title: string; body: string; cta_label?: string }>;

  /** Persisted targeting only: markets, countries, membership tiers. */
  @Prop({ type: MongooseSchema.Types.Mixed, required: true, default: {} })
  audience: {
    markets?: string[];
    countries?: string[];
    membership_tiers?: string[];
  };

  /** Absent on legacy rows; readers treat that as `['push']`. */
  @Prop({
    type: [String],
    required: false,
    enum: [...NOTIFICATION_CAMPAIGN_CHANNELS],
  })
  channels?: string[];

  /** Relative in-app path, e.g. `/wallet`. Never an absolute URL. */
  @Prop({ type: String, required: false, trim: true })
  path?: string;

  @Prop({ type: Date, required: false, default: null })
  scheduled_at?: Date | null;

  /** Audience preview explicitly approved when this schedule was saved. */
  @Prop({ type: Number, required: false, min: 0 })
  scheduled_recipient_count?: number;

  /** Fresh audience count observed when a due schedule failed closed. */
  @Prop({ type: Number, required: false, min: 0 })
  schedule_actual_recipient_count?: number;

  @Prop({
    type: String,
    required: false,
    enum: [
      'audience_drift',
      'missing_approval',
      'scheduler_error',
      'inbox_disabled',
      'promo_locked',
      'approval_required',
      'update_invalid',
    ],
  })
  schedule_review_reason?: string;

  @Prop({ type: String, required: false })
  schedule_lease_token?: string;

  @Prop({ type: Date, required: false })
  schedule_lease_expires_at?: Date;

  @Prop({ type: Number, required: false, default: 0, min: 0 })
  schedule_attempts?: number;

  /** Identifies one send attempt; stamped on every outbox job it creates. */
  @Prop({ type: String, required: false })
  send_token?: string;

  @Prop({ type: Date, required: false, default: null })
  send_started_at?: Date | null;

  @Prop({ type: Date, required: false, default: null })
  sent_at?: Date | null;

  @Prop({ type: Date, required: false, default: null })
  cancelled_at?: Date | null;

  /** Audience size resolved at send time. The audit number, not a live count. */
  @Prop({ type: Number, required: false, default: 0, min: 0 })
  recipient_count?: number;

  /** Recipients the fan-out actually claimed, incremented per batch. */
  @Prop({ type: Number, required: false, default: 0, min: 0 })
  dispatched_count?: number;

  /** Admin id that started the send. Audit only. */
  @Prop({ type: String, required: false })
  sent_by?: string;

  /* -------------------------------------------------------------------- */
  /* "GoGoCash updates" (inbox channel). All optional: expand-only.        */
  /* -------------------------------------------------------------------- */

  /** `service` | `promotional`. Required by the service when `inbox` is chosen. */
  @Prop({ type: String, required: false, enum: [...CAMPAIGN_CATEGORIES] })
  category?: string;

  /** End of an in-app update. Required for promotional. */
  @Prop({ type: Date, required: false })
  expires_at?: Date | null;

  /** Set once by retract; hides the update from every member at once. */
  @Prop({ type: Date, required: false })
  retracted_at?: Date | null;

  @Prop({ type: String, required: false })
  retracted_by?: string;

  /** Staff-only text, at most 200 characters. Never shown to members. */
  @Prop({ type: String, required: false, trim: true })
  retract_reason?: string;

  /** Admin ids. `updated_by` is the last editor; neither may approve. */
  @Prop({ type: String, required: false })
  created_by?: string;

  @Prop({ type: String, required: false })
  updated_by?: string;

  /** Second admin who approved the current copy. Cleared by any edit. */
  @Prop({ type: String, required: false })
  approved_by?: string;

  @Prop({ type: Date, required: false })
  approved_at?: Date | null;

  /**
   * SHA-256 of the content the approver signed off (`campaignApprovalHash`).
   * Send refuses unless it still matches the document; cleared by any edit.
   */
  @Prop({ type: String, required: false })
  approved_content_hash?: string;

  /**
   * Set when a second admin sent the campaign back to draft (#4232 BE-18):
   * the note for the writer (at most 200 characters, staff only), who sent it
   * back (their email, else their username) and when. Cleared by the next
   * edit or approval.
   */
  @Prop({ type: NotificationCampaignSendBackSchema, required: false })
  send_back?: { note: string; by: string; at: Date } | null;

  /**
   * D5 (#4232): true on every campaign created, saved, started, or cancelled
   * before it started sending, since every campaign needs a second admin. A
   * sending, sent or cancelled campaign
   * without it left draft under the earlier rule (promotional, or in-app copy
   * with a claim), and the API answers `approval_required` by that rule, so a
   * campaign sent before D5 does not read as an unapproved one.
   */
  @Prop({ type: Boolean, required: false })
  approval_required?: boolean;

  /** `auditNotificationCampaignAudience` counts, stored when the send starts. */
  @Prop({ type: MongooseSchema.Types.Mixed, required: false })
  audience_audit?: Record<string, unknown>;
}

export const NotificationCampaignSchema = SchemaFactory.createForClass(
  NotificationCampaignDoc,
);

// The admin list is scoped by market and ordered newest-first.
NotificationCampaignSchema.index(
  { market: 1, createdAt: -1 },
  { name: 'notification_campaigns_market_recent' },
);

NotificationCampaignSchema.index(
  { status: 1, scheduled_at: 1, schedule_lease_expires_at: 1 },
  { name: 'notification_campaigns_schedule_due' },
);
