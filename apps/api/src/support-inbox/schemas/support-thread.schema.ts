import {
  SUPPORT_CHANNELS,
  SUPPORT_CSAT_REASONS,
  SUPPORT_CSAT_SCORES,
  SUPPORT_RESOLVED_VIA,
  SUPPORT_THREAD_STATUSES,
  type SupportChannel,
  type SupportCsatReason,
  type SupportCsatScore,
  type SupportResolvedVia,
  type SupportThreadStatus,
} from '@gogocash/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { SUPPORT_THREAD_INDEXES } from '../support-inbox-indexes';

// The contract is the single source for these vocabularies (plan §18). Keep
// re-exporting them here so existing imports of this module keep working.
export { SUPPORT_CHANNELS, SUPPORT_THREAD_STATUSES };
export type { SupportChannel, SupportThreadStatus };

export type SupportThreadCsat = {
  score: SupportCsatScore;
  reason: SupportCsatReason | null;
  at: Date;
};

const SupportThreadCsatSchema = new MongooseSchema<SupportThreadCsat>(
  {
    score: { type: String, enum: [...SUPPORT_CSAT_SCORES], required: true },
    reason: { type: String, enum: [...SUPPORT_CSAT_REASONS], default: null },
    at: { type: Date, required: true },
  },
  { _id: false },
);

/**
 * #4273: an in-app chat blocked by staff (the v2 inbox). The reason is free
 * text about a member: it is shown to admins and joins the member's data
 * export, and is never logged. The admin is kept as Platform activity names
 * admins.
 */
export type SupportThreadBlock = {
  reason: string;
  at: Date;
  by_admin_id: string;
  by_label: string;
};

const SupportThreadBlockSchema = new MongooseSchema<SupportThreadBlock>(
  {
    reason: { type: String, required: true },
    at: { type: Date, required: true },
    by_admin_id: { type: String, required: true },
    by_label: { type: String, required: true },
  },
  { _id: false },
);

export type SupportThreadDocument = HydratedDocument<SupportThread>;

/**
 * Expand-only (plan §5.8): every field added in S4 is optional with a null
 * default, so rows written before S4 stay valid and unchanged until touched.
 */
@Schema({ collection: 'support_threads', timestamps: true, autoIndex: false })
export class SupportThread {
  @Prop({ type: String, required: true, enum: SUPPORT_CHANNELS })
  channel: SupportChannel;

  /** Provider user id (LINE/Messenger), or the GoGoCash user id for in_app. */
  @Prop({ type: String, required: true })
  channel_user_id: string;

  @Prop({ type: Types.ObjectId, required: false, default: null })
  gogocash_user_id: Types.ObjectId | null;

  /**
   * `'admin' | 'id_line' | 'app_session'` (SUPPORT_LINKED_HOW). Stored as a
   * free string on purpose: an enum here could reject legacy rows.
   */
  @Prop({ type: String, required: false, default: null })
  linked_how: string | null;

  @Prop({
    type: String,
    required: true,
    enum: SUPPORT_THREAD_STATUSES,
    default: 'open',
  })
  status: SupportThreadStatus;

  @Prop({ type: Date, required: true })
  last_inbound_at: Date;

  @Prop({ type: Date, required: false, default: null })
  messaging_window_ends_at: Date | null;

  /**
   * Newest delivered message in either direction; drives the paged inbox
   * sort. Rows written before S4 have none until the owner-run backfill
   * (`scripts/migrate-support-thread-last-message-at.ts`); reads fall back to
   * `last_inbound_at`.
   */
  @Prop({ type: Date, required: false, default: null })
  last_message_at: Date | null;

  @Prop({ type: Date, required: false, default: null })
  member_last_read_at: Date | null;

  /**
   * `_id` tie-break of the member's read position (with
   * `member_last_read_at`, the `(createdAt, _id)` of the last message read).
   * Null covers every message at that millisecond, which is how rows marked
   * before this field existed read.
   */
  @Prop({ type: Types.ObjectId, required: false, default: null })
  member_last_read_id: Types.ObjectId | null;

  @Prop({ type: Date, required: false, default: null })
  staff_last_read_at: Date | null;

  @Prop({ type: Date, required: false, default: null })
  last_member_push_at: Date | null;

  @Prop({ type: Date, required: false, default: null })
  last_auto_ack_at: Date | null;

  @Prop({ type: Date, required: false, default: null })
  closed_at: Date | null;

  @Prop({ type: String, required: false, default: null })
  closed_by_admin_id: string | null;

  @Prop({
    type: String,
    required: false,
    enum: SUPPORT_RESOLVED_VIA,
    default: null,
  })
  resolved_via: SupportResolvedVia | null;

  @Prop({ type: SupportThreadCsatSchema, required: false, default: null })
  csat: SupportThreadCsat | null;

  /** Staff mute (S14): member sends are refused until this instant. */
  @Prop({ type: Date, required: false, default: null })
  support_blocked_until: Date | null;

  /**
   * #4273 (v2 inbox): staff block of an in-app chat, with no end date. While
   * set, every member send returns 403 `SUPPORT_CHAT_PAUSED`, as a mute does.
   */
  @Prop({ type: SupportThreadBlockSchema, required: false, default: null })
  support_block: SupportThreadBlock | null;

  /**
   * #4273 team flags, shared by every admin. Absent reads as false, so rows
   * written before them stay valid and unchanged until touched.
   * `staff_marked_unread`: "Mark as unread"; staff reading the chat clears it.
   */
  @Prop({ type: Boolean, required: false, default: null })
  staff_marked_unread: boolean | null;

  @Prop({ type: Boolean, required: false, default: null })
  staff_following: boolean | null;

  /** Alerts off: no new-message alert; the member can still write. */
  @Prop({ type: Boolean, required: false, default: null })
  staff_alerts_muted: boolean | null;

  /**
   * Last activity + 730 days (D-13). Maintained on every write from S4. Read
   * by the retention sweep (S14, `support-retention.service.ts`), which ships
   * off behind SUPPORT_RETENTION_SWEEP_ENABLED.
   */
  @Prop({ type: Date, required: false, default: null })
  retain_until: Date | null;

  /** Reserved; unused in v1. */
  @Prop({ type: String, required: false, default: null })
  assigned_admin_id: string | null;
}

export const SupportThreadSchema = SchemaFactory.createForClass(SupportThread);
for (const spec of SUPPORT_THREAD_INDEXES) {
  SupportThreadSchema.index({ ...spec.keys }, { ...(spec.options ?? {}) });
}
// Pre-S4 declaration, kept (expand-only). The paged list now sorts on
// last_message_at; the legacy list still sorts on this.
SupportThreadSchema.index({ last_inbound_at: -1 });
