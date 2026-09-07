import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  SPONSOR_ENTITY_LEGAL_NAME,
  SPONSOR_ENTITY_REG,
  SPONSOR_INVOICE_KINDS,
  SPONSOR_INVOICE_STATUSES,
  type SponsorInvoiceKind,
  type SponsorInvoiceStatus,
} from '../sponsor.contract';

import { SponsorCampaign } from './sponsor-campaign.schema';

export type SponsorInvoiceDocument = HydratedDocument<SponsorInvoice>;

export const SPONSOR_INVOICE_COLLECTION = 'sponsor_invoices';

/**
 * Slot or CPA invoice for a campaign (PRD §10.6). Entity defaults to
 * GOGO HOLDING LP / หจก. โกโก โฮลดิ้ง · `0323568000161`.
 *
 * `autoIndex: false` — `sponsor_invoice_campaign_kind` via migrate:sponsor-indexes.
 */
@Schema({
  timestamps: true,
  collection: SPONSOR_INVOICE_COLLECTION,
  autoIndex: false,
})
export class SponsorInvoice {
  @Prop({
    type: Types.ObjectId,
    required: true,
    ref: SponsorCampaign.name,
  })
  campaign_id: Types.ObjectId;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_INVOICE_KINDS],
  })
  kind: SponsorInvoiceKind;

  /** Pre-VAT amount in satang. */
  @Prop({ type: Number, required: true, min: 0 })
  amount_satang: number;

  @Prop({ type: Number, required: false, min: 0 })
  vat_satang?: number;

  @Prop({ type: String, required: true, trim: true, default: 'THB' })
  currency: string;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_INVOICE_STATUSES],
    default: 'draft' as SponsorInvoiceStatus,
  })
  status: SponsorInvoiceStatus;

  @Prop({ type: String, required: false, trim: true })
  promptpay_ref?: string;

  @Prop({ type: String, required: true, trim: true })
  prepared_by: string;

  @Prop({ type: String, required: false, trim: true })
  signed_off_by?: string;

  @Prop({ type: Date, required: false })
  signed_off_at?: Date;

  @Prop({
    type: String,
    required: true,
    trim: true,
    default: SPONSOR_ENTITY_LEGAL_NAME,
  })
  entity_legal_name: string;

  @Prop({
    type: String,
    required: true,
    trim: true,
    default: SPONSOR_ENTITY_REG,
  })
  entity_reg: string;

  @Prop({ type: String, required: false, trim: true })
  csv_brand_path?: string;

  @Prop({ type: String, required: false, trim: true })
  csv_internal_path?: string;

  @Prop({ type: Date, required: false })
  due_at?: Date;
}

export const SponsorInvoiceSchema =
  SchemaFactory.createForClass(SponsorInvoice);

SponsorInvoiceSchema.index(
  { campaign_id: 1, kind: 1 },
  { name: 'sponsor_invoice_campaign_kind' },
);
