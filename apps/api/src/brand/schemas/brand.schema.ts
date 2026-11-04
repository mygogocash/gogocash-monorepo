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
 * #4537: one country's program order, set on the brand page. The first is the
 * Primary, then 2nd, 3rd and so on. Admin-only, like `main_links`.
 */
export type BrandProgramOrder = {
  country: string;
  offer_ids: Types.ObjectId[];
  /**
   * The program members got when the order was last saved or checked; null
   * when none could serve. A change from it is a takeover the system writes
   * to the brand history (`program-takeover.ts`).
   */
  in_use_offer_id?: Types.ObjectId | null;
  set_by?: string;
  set_at?: Date;
};

/**
 * #3981: why, who and when a brand was switched off, and exactly which of its
 * programs the switch-off hid (they were on, it switched them off).
 * Switching the brand on shows those programs again and removes this record.
 */
export type BrandSwitchedOff = {
  reason: string;
  /** The admin's id. */
  by_id: string;
  /** The admin's name as recorded: email, else username. */
  by: string;
  at: Date;
  offer_ids: Types.ObjectId[];
};

const BrandSwitchedOffSchema = new MongooseSchema<BrandSwitchedOff>(
  {
    reason: { type: String, required: true },
    by_id: { type: String, required: true },
    by: { type: String, required: true },
    at: { type: Date, required: true },
    offer_ids: {
      type: [{ type: MongooseSchema.Types.ObjectId, ref: 'Offer' }],
      default: [],
    },
  },
  { _id: false },
);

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

  /**
   * #3980 — previous `brand_slug` values kept so customer links with an old
   * slug still resolve, and so no other brand can take a retired slug. The
   * current `brand_slug` is never listed here.
   */
  @Prop({ type: [String], default: undefined })
  former_slugs?: string[];

  @Prop({ trim: true })
  default_country?: string;

  @Prop({ default: false })
  is_global: boolean;

  /**
   * #4365 (BE-26): the countries the brand is in, ISO-2 codes in the admin's
   * order; an empty list means worldwide. Expand phase: absent until an admin
   * sets it (`PUT /brand/:id/countries`) or the backfill
   * (`scripts/backfill-brand-countries.ts`) fills it from the brand's
   * programs. No default, so existing brands read as not set. Nothing
   * customer-facing reads it yet; `is_global` and `default_country` stay the
   * source of truth until the readers switch.
   */
  @Prop({ type: [String], default: undefined })
  countries?: string[];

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

  /**
   * #4537: the admin's program order per country (ISO-2): the Primary first,
   * then 2nd, 3rd and so on. Customers get the first program in the order
   * that can serve them. Absent until an admin saves an order for a country;
   * until then the country keeps today's main-link rule. The Primary is also
   * kept in `main_links` so every reader of the main link agrees.
   */
  @Prop({
    type: [
      {
        _id: false,
        country: { type: String, required: true },
        offer_ids: {
          type: [{ type: MongooseSchema.Types.ObjectId, ref: 'Offer' }],
          default: undefined,
        },
        in_use_offer_id: { type: MongooseSchema.Types.ObjectId, ref: 'Offer' },
        set_by: { type: String },
        set_at: { type: Date },
      },
    ],
    default: undefined,
  })
  program_orders?: BrandProgramOrder[];

  /**
   * #3981: set only while the brand is switched off with
   * `PATCH /brand/:id/switch`; absent otherwise (no default, so existing
   * brands need no backfill). Admin-only: `toPublicBrand` never sends it.
   */
  @Prop({ type: BrandSwitchedOffSchema, required: false })
  switched_off?: BrandSwitchedOff;
}

export const BrandSchema = SchemaFactory.createForClass(Brand);

// Sparse unique indexes backstop check-then-write slug availability. Additive —
// already present; do not drop. Concurrent writers still fail closed on duplicate.
BrandSchema.index({ brand_slug: 1 }, { unique: true, sparse: true });
BrandSchema.index({ shop_slug: 1 }, { unique: true, sparse: true });
/** #3980 — resolve and uniqueness for retired URL slugs. */
BrandSchema.index({ former_slugs: 1 }, { sparse: true });
BrandSchema.index({ disabled: 1, brand_name: 1 });
BrandSchema.index({ is_global: 1 });
BrandSchema.index({ shop_status: 1, shop_visible: 1 });
