import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type AffiliateProductImportDocument =
  HydratedDocument<AffiliateProductImport>;
export type AffiliateProductImportStatus =
  'pending_review' | 'approved' | 'rejected';

/**
 * Private partner-feed candidate. It is intentionally separate from
 * CatalogProduct: importing a feed record cannot change GoGo-owned price,
 * inventory, orders, or fulfilment.
 */
@Schema({ collection: 'affiliate_product_imports', timestamps: true })
export class AffiliateProductImport {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Brand',
    required: true,
    index: true,
  })
  brand_id!: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Offer',
    required: true,
    index: true,
  })
  integration_id!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 180 })
  external_product_id!: string;

  @Prop({ required: true, trim: true, maxlength: 300 })
  partner_title!: string;

  @Prop({ trim: true, maxlength: 4000 })
  partner_description?: string;

  @Prop({ trim: true, maxlength: 2000 })
  destination_url?: string;

  @Prop({ trim: true, maxlength: 16 })
  partner_currency?: string;

  /** Feed metadata only; never copied into catalog pricing automatically. */
  @Prop({ type: Number, min: 0 })
  partner_price_amount?: number;

  @Prop({
    type: String,
    enum: ['available', 'unavailable', 'unknown'],
    default: 'unknown',
  })
  partner_availability!: 'available' | 'unavailable' | 'unknown';

  @Prop({
    type: String,
    required: true,
    enum: ['pending_review', 'approved', 'rejected'],
    default: 'pending_review',
  })
  status!: AffiliateProductImportStatus;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'CatalogProduct' })
  approved_catalog_product_id?: Types.ObjectId;

  @Prop({ trim: true })
  reviewed_by?: string;

  @Prop({ type: Date })
  reviewed_at?: Date;

  @Prop({ trim: true, maxlength: 1000 })
  rejection_reason?: string;

  @Prop({ type: Date, required: true, default: Date.now })
  partner_last_synced_at!: Date;

  @Prop({
    type: String,
    required: true,
    enum: ['succeeded', 'failed'],
    default: 'succeeded',
  })
  partner_last_sync_state!: 'succeeded' | 'failed';

  @Prop({ trim: true, maxlength: 128 })
  partner_payload_hash?: string;
}

export const AffiliateProductImportSchema = SchemaFactory.createForClass(
  AffiliateProductImport,
);
AffiliateProductImportSchema.set('autoIndex', false);

AffiliateProductImportSchema.index(
  { brand_id: 1, integration_id: 1, external_product_id: 1 },
  { unique: true, name: 'affiliate_product_import_external_identity_unique' },
);
AffiliateProductImportSchema.index({ brand_id: 1, status: 1, updatedAt: -1 });
