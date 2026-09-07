import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  SPONSOR_ACCOUNT_STATUSES,
  SPONSOR_PARTNER_TYPES,
  type SponsorAccountStatus,
  type SponsorPartnerType,
} from '../sponsor.contract';

export type SponsorAccountDocument = HydratedDocument<SponsorAccount>;

/**
 * Explicit collection name so a Mongoose auto-pluralisation change cannot
 * silently point a redeploy at an empty collection. Same convention as
 * `PARTNER_APP_COLLECTION`.
 */
export const SPONSOR_ACCOUNT_COLLECTION = 'sponsor_accounts';

/**
 * Internal B2B sponsor record (PRD §10.1). Ecom or SaaS partner legal entity
 * used for invoicing and campaign ownership — not the Involve Offer catalog.
 *
 * `autoIndex: false` — indexes are created by `migrate:sponsor-indexes`.
 */
@Schema({
  timestamps: true,
  collection: SPONSOR_ACCOUNT_COLLECTION,
  autoIndex: false,
})
export class SponsorAccount {
  @Prop({ type: String, required: true, trim: true })
  legal_name: string;

  @Prop({ type: String, required: false, trim: true })
  legal_name_th?: string;

  @Prop({ type: String, required: true, trim: true })
  tax_id: string;

  @Prop({ type: String, required: true, trim: true, lowercase: true })
  billing_email: string;

  @Prop({ type: String, required: false, trim: true })
  billing_phone?: string;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_PARTNER_TYPES],
  })
  partner_type: SponsorPartnerType;

  @Prop({
    type: String,
    required: true,
    enum: [...SPONSOR_ACCOUNT_STATUSES],
    default: 'prospect' as SponsorAccountStatus,
  })
  status: SponsorAccountStatus;

  /** Catalog / brand mapping for ecom partners when linked. */
  @Prop({ type: String, required: false, trim: true })
  merchant_catalog_id?: string;

  /** SaaS partner app id when mapped. */
  @Prop({ type: String, required: false, trim: true })
  saas_app_id?: string;

  @Prop({ type: Date, required: false })
  dpa_accepted_at?: Date;
}

export const SponsorAccountSchema =
  SchemaFactory.createForClass(SponsorAccount);
