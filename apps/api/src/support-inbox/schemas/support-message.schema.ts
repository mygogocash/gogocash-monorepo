import {
  SUPPORT_CONTEXT_TYPES,
  SUPPORT_DELIVERY_KINDS,
  SUPPORT_DELIVERY_STATES,
  SUPPORT_MESSAGE_KINDS,
  SUPPORT_SELF_SERVE_OUTCOMES,
  SUPPORT_TOPICS,
  type SupportContextType,
  type SupportDeliveryKind,
  type SupportDeliveryState,
  type SupportMessageKind,
  type SupportSelfServeOutcome,
  type SupportTopic,
} from '@gogocash/contracts';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { SUPPORT_MESSAGE_INDEXES } from '../support-inbox-indexes';
import { SUPPORT_CHANNELS, type SupportChannel } from './support-thread.schema';

export const SUPPORT_DIRECTIONS = ['inbound', 'outbound'] as const;
export type SupportDirection = (typeof SUPPORT_DIRECTIONS)[number];

/**
 * Source record copied at attach time. Money is stored exactly as the source
 * stores it (integer minor units) and never recomputed here.
 */
export type SupportContextSnapshot = {
  shop_name: string | null;
  source_status: string | null;
  amount_minor: number | null;
  currency: string | null;
  occurred_at: Date | null;
};

export type SupportMessageContext = {
  type: SupportContextType;
  ref_id: Types.ObjectId;
  snapshot: SupportContextSnapshot | null;
};

const SupportContextSnapshotSchema = new MongooseSchema<SupportContextSnapshot>(
  {
    shop_name: { type: String, default: null },
    source_status: { type: String, default: null },
    amount_minor: {
      type: Number,
      default: null,
      validate: {
        validator: (value: unknown) =>
          value === null || value === undefined || Number.isSafeInteger(value),
        message: 'amount_minor must be an integer in minor units.',
      },
    },
    currency: { type: String, default: null },
    occurred_at: { type: Date, default: null },
  },
  { _id: false },
);

const SupportMessageContextSchema = new MongooseSchema<SupportMessageContext>(
  {
    type: { type: String, enum: [...SUPPORT_CONTEXT_TYPES], required: true },
    ref_id: { type: Types.ObjectId, required: true },
    snapshot: { type: SupportContextSnapshotSchema, default: null },
  },
  { _id: false },
);

export type SupportMessageDocument = HydratedDocument<SupportMessage>;

/**
 * Expand-only (plan §5.8). `body` stays required: system/auto-reply rows store
 * an English fallback so admin always has text; image-only rows use
 * `"[image]"`.
 */
@Schema({ collection: 'support_messages', timestamps: true, autoIndex: false })
export class SupportMessage {
  @Prop({ type: Types.ObjectId, required: true })
  thread_id: Types.ObjectId;

  @Prop({ type: String, required: true, enum: SUPPORT_CHANNELS })
  channel: SupportChannel;

  /**
   * Provider id for inbound rows. Outbound staff rows use
   * `out:<threadId>:<client_request_id>`, or without a key the server-derived
   * `out:<threadId>:auto:<sha256(staff, text) prefix>:<2-minute bucket>`;
   * in-app member rows use `in_app:<sub>:<client_message_id>`.
   */
  @Prop({ type: String, required: true })
  provider_message_id: string;

  /**
   * Outbound staff claims only: the UUID sent as LINE `X-Line-Retry-Key` on
   * every attempt of this claim, so a retry after an ambiguous failure is
   * delivered (and billed) at most once. Expand-only; absent on other rows.
   */
  @Prop({ type: String, required: false, default: undefined })
  provider_retry_key?: string;

  @Prop({ type: String, required: true, enum: SUPPORT_DIRECTIONS })
  direction: SupportDirection;

  @Prop({ type: String, required: true })
  body: string;

  @Prop({ type: String, required: false, default: null })
  sent_by_admin_id: string | null;

  /** Absent on legacy rows means `text`. */
  @Prop({
    type: String,
    required: false,
    enum: SUPPORT_MESSAGE_KINDS,
    default: 'text',
  })
  kind: SupportMessageKind;

  @Prop({ type: String, required: false, default: null })
  system_code: string | null;

  /** Ids and enum values only — never free text. */
  @Prop({ type: MongooseSchema.Types.Mixed, required: false, default: null })
  system_vars: Record<string, string | number | boolean> | null;

  @Prop({ type: String, required: false, enum: SUPPORT_TOPICS, default: null })
  topic: SupportTopic | null;

  @Prop({ type: SupportMessageContextSchema, required: false, default: null })
  context: SupportMessageContext | null;

  @Prop({
    type: String,
    required: false,
    enum: SUPPORT_SELF_SERVE_OUTCOMES,
    default: null,
  })
  outcome: SupportSelfServeOutcome | null;

  /** Unset unless the message carries attachments (no empty arrays written). */
  @Prop({ type: [String], required: false, default: undefined })
  attachment_ids?: string[];

  @Prop({ type: String, required: false, default: null })
  sender_display_name: string | null;

  /** How an outbound row was delivered; null for inbound rows. */
  @Prop({
    type: String,
    required: false,
    enum: SUPPORT_DELIVERY_KINDS,
    default: null,
  })
  delivery_kind: SupportDeliveryKind | null;

  /**
   * Claim-first staff sends: `pending` → `sent` | `failed`. No default:
   * absent means `sent` (every pre-S4 row).
   */
  @Prop({ type: String, required: false, enum: SUPPORT_DELIVERY_STATES })
  delivery_state?: SupportDeliveryState;

  createdAt?: Date;
  updatedAt?: Date;
}

export const SupportMessageSchema =
  SchemaFactory.createForClass(SupportMessage);
for (const spec of SUPPORT_MESSAGE_INDEXES) {
  SupportMessageSchema.index({ ...spec.keys }, { ...(spec.options ?? {}) });
}
// Pre-S4 declaration, kept (expand-only); superseded by (thread_id, createdAt, _id).
SupportMessageSchema.index({ thread_id: 1, createdAt: 1 });
