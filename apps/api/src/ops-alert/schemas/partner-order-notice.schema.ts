import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * #3133 C1 — append-only log of every partner order notice (Involve postback
 * today). Records what happened to each notice: saved, held, dropped, or a
 * save failure — with a machine reason. No member PII.
 *
 * Readers: the 24h silence alert, the daily ops report totals, and (later)
 * an admin tracking-health page. Writers: Involve conversion ingest only.
 */
export const PARTNER_ORDER_NOTICE_COLLECTION = 'partner_order_notices';

export const PARTNER_ORDER_NOTICE_OUTCOMES = [
  'saved',
  'held',
  'dropped',
  'save_failed',
] as const;
export type PartnerOrderNoticeOutcome =
  (typeof PARTNER_ORDER_NOTICE_OUTCOMES)[number];

/** Involve Asia is the first (and currently only) notice partner. */
export const PARTNER_ORDER_NOTICE_PARTNERS = ['involve'] as const;
export type PartnerOrderNoticePartner =
  (typeof PARTNER_ORDER_NOTICE_PARTNERS)[number];

export const PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX =
  'partner_order_notice_partner_time_v1';
export const PARTNER_ORDER_NOTICE_TIME_INDEX = 'partner_order_notice_time_v1';

/** 180 days — longer than tap retention so a quiet month stays queryable. */
export const PARTNER_ORDER_NOTICE_RETENTION_SECONDS = 180 * 24 * 60 * 60;

export type PartnerOrderNoticeDocument = HydratedDocument<PartnerOrderNotice>;

@Schema({
  collection: PARTNER_ORDER_NOTICE_COLLECTION,
  versionKey: false,
})
export class PartnerOrderNotice {
  @Prop({
    type: String,
    required: true,
    enum: [...PARTNER_ORDER_NOTICE_PARTNERS],
  })
  partner: PartnerOrderNoticePartner;

  /** Server clock when the notice was accepted (UTC). */
  @Prop({ type: Date, required: true })
  received_at: Date;

  @Prop({
    type: String,
    required: true,
    enum: [...PARTNER_ORDER_NOTICE_OUTCOMES],
  })
  outcome: PartnerOrderNoticeOutcome;

  /** Stable machine reason, e.g. `unmappable_payload`, `quarantined`. */
  @Prop({ type: String, required: false })
  reason?: string;

  /**
   * Partner conversion id when known. Never a member id, email, or order
   * product name — PDPA: internal id only.
   */
  @Prop({ type: String, required: false })
  conversion_ref?: string;

  /** Offer / programme id when known (catalogue id, not member data). */
  @Prop({ type: Number, required: false })
  offer_id?: number;
}

export const PartnerOrderNoticeSchema =
  SchemaFactory.createForClass(PartnerOrderNotice);

PartnerOrderNoticeSchema.index(
  { partner: 1, received_at: -1 },
  { name: PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX },
);
PartnerOrderNoticeSchema.index(
  { received_at: 1 },
  {
    name: PARTNER_ORDER_NOTICE_TIME_INDEX,
    expireAfterSeconds: PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
  },
);
