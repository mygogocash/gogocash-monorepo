import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import {
  CategoryMediaAsset,
  CategoryMediaAssetSchema,
} from 'src/offer/schemas/category.schema';

export type BrandDocument = HydratedDocument<Brand>;

export type BrandMainLink = {
  country: string;
  offer_id: Types.ObjectId;
  set_by?: string;
  set_at?: Date;
};

/**
 * Brand parent entity that groups country-specific Offer variants.
 *
 * Commerce catalog uses the same Brand as the shop source of truth. Shop fields
 * are optional so existing cashback/affiliate brand records remain valid until
 * an admin explicitly publishes a shop profile.
 */
@Schema({ timestamps: true })
export class Brand {
  @Prop({ required: true, trim: true })
  brand_name: string;

  @Prop({ required: true, trim: true, lowercase: true })
  brand_slug: string;

  @Prop({ trim: true })
  default_country?: string;

  @Prop({ default: false })
  is_global: boolean;

  @Prop({ trim: true })
  logo?: string;

  /** Durable R2 ownership proof for the square customer/admin logo. */
  @Prop({ type: CategoryMediaAssetSchema, required: false })
  logo_asset?: CategoryMediaAsset;

  @Prop({ trim: true })
  logo_circle?: string;

  /** Durable R2 ownership proof for the circle logo. */
  @Prop({ type: CategoryMediaAssetSchema, required: false })
  logo_circle_asset?: CategoryMediaAsset;

  @Prop({ trim: true })
  banner?: string;

  /** Durable R2 ownership proof for the wide Brand/shop banner. */
  @Prop({ type: CategoryMediaAssetSchema, required: false })
  banner_asset?: CategoryMediaAsset;

  @Prop({ trim: true })
  description: string;

  @Prop({ type: [String], default: [] })
  categories: string[];

  @Prop({ trim: true, lowercase: true })
  shop_slug?: string;

  @Prop({
    type: String,
    default: 'draft',
    enum: ['draft', 'published', 'archived'],
  })
  shop_status?: 'draft' | 'published' | 'archived';

  @Prop({ default: false })
  shop_visible?: boolean;

  @Prop({ type: String, default: 'gogocash', enum: ['gogocash'] })
  fulfillment_owner?: 'gogocash';

  @Prop({ trim: true })
  support_email?: string;

  @Prop({ trim: true })
  support_url?: string;

  @Prop({ trim: true })
  return_policy?: string;

  @Prop({ trim: true })
  shipping_policy?: string;

  @Prop({ default: false })
  disabled: boolean;

  /**
   * `legacy` preserves current offer-country behavior during migration. New
   * Brands move to `route-priority`, which fails closed when no enabled route
   * exists for the requested/default country.
   */
  @Prop({ type: String, enum: ['legacy', 'route-priority'], default: 'legacy' })
  route_mode!: 'legacy' | 'route-priority';

  /**
   * The admin's main link per country: the programme (offer) the app opens for
   * this brand there. Admin-only for now; nothing customer-facing reads it yet.
   * Deliberately NOT `brand_routes`: a route write flips `route_mode` and
   * rewrites the offer's countries, both of which customers feel.
   */
  @Prop({
    type: [
      {
        _id: false,
        country: { type: String, required: true },
        offer_id: {
          type: MongooseSchema.Types.ObjectId,
          ref: 'Offer',
          required: true,
        },
        set_by: { type: String },
        set_at: { type: Date },
      },
    ],
    default: undefined,
  })
  main_links?: BrandMainLink[];
}

export const BrandSchema = SchemaFactory.createForClass(Brand);

// Sparse unique indexes backstop check-then-write slug availability. Additive —
// already present; do not drop. Concurrent writers still fail closed on duplicate.
BrandSchema.index({ brand_slug: 1 }, { unique: true, sparse: true });
BrandSchema.index({ shop_slug: 1 }, { unique: true, sparse: true });
BrandSchema.index({ disabled: 1, brand_name: 1 });
BrandSchema.index({ is_global: 1 });
BrandSchema.index({ shop_status: 1, shop_visible: 1 });
