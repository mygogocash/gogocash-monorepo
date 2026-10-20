import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { SHOP_MARKETPLACES, type ShopMarketplace } from '../shop-link.rules';

/**
 * #2835 — shops inside Shopee / Lazada, managed on the admin Shops page.
 *
 * Separate from `involve_shops` on purpose: that collection is the nightly
 * Involve Commissions Xtra feed, upserted and soft-deleted by the sync, so an
 * admin edit there would be overwritten. A shop link is owned by the admin;
 * `source: 'involve_xtra'` marks shops the admin imported from that feed (see
 * `shop-link-xtra-import.plan.ts`).
 *
 * Nothing customer-facing reads this collection yet. `shop_url` is always the
 * shop's own page on the marketplace site, never a partner tracking link: a
 * customer surface must mint it through `POST /affiliate/tracking-link` (the
 * member-tagged, tap-recorded mint) with `shop_url` as the deeplink.
 *
 * `autoIndex: false`, the repo rule: an API deploy never builds indexes. The
 * indexes below are created by `npm run migrate:shop-link-indexes`
 * (`shop-link-index.migration.ts`), and admin writes wait for the unique ones.
 */
export const SHOP_LINK_COLLECTION = 'shop_links';

export const SHOP_LINK_KEY_INDEX = 'shop_link_key_unique_v1';
export const SHOP_LINK_XTRA_SHOP_INDEX = 'shop_link_involve_shop_unique_v1';
export const SHOP_LINK_MARKET_INDEX = 'shop_link_market_country_enabled_v1';
export const SHOP_LINK_OFFER_INDEX = 'shop_link_offer_v1';

export const SHOP_LINK_SOURCES = ['admin', 'involve_xtra'] as const;
export type ShopLinkSource = (typeof SHOP_LINK_SOURCES)[number];

export type ShopLinkDocument = HydratedDocument<ShopLink>;

@Schema({
  collection: SHOP_LINK_COLLECTION,
  timestamps: true,
  autoIndex: false,
})
export class ShopLink {
  @Prop({ required: true, trim: true, maxlength: 120 })
  shop_name!: string;

  /** The brand the shop sits inside. */
  @Prop({ required: true, type: String, enum: SHOP_MARKETPLACES })
  marketplace!: ShopMarketplace;

  /** ISO-2. One shop, one country. */
  @Prop({ required: true, trim: true, uppercase: true })
  country!: string;

  /** The shop's own page, stored without query or fragment. */
  @Prop({ required: true, trim: true })
  shop_url!: string;

  /** Duplicate check: site host without `www.` plus the lower-cased path. */
  @Prop({ required: true, trim: true })
  shop_key!: string;

  /** The programme (offer) whose tracking the shop link goes through. */
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Offer', required: true })
  offer_id!: Types.ObjectId;

  /** Cashback shown to customers for this shop, in percent (2.5 = 2.5%). */
  @Prop({ required: true, min: 0, max: 100 })
  cashback_rate!: number;

  @Prop({ trim: true, default: null, type: String })
  logo_url?: string | null;

  @Prop({ required: true, type: String, enum: SHOP_LINK_SOURCES })
  source!: ShopLinkSource;

  /** Involve `shop_id` when imported from Commissions Xtra. */
  @Prop({ type: Number, default: null })
  involve_shop_id?: number | null;

  /** Xtra rates expire; both dates optional. */
  @Prop({ type: Date, default: null })
  xtra_valid_from?: Date | null;

  @Prop({ type: Date, default: null })
  xtra_valid_until?: Date | null;

  /** Off until an admin switches it on. */
  @Prop({ required: true, default: false })
  enabled!: boolean;

  /**
   * When an admin last changed an imported row's content (anything but the
   * on/off switch). The Xtra import never touches a row once this is set.
   */
  @Prop({ type: Date, default: null })
  admin_edited_at?: Date | null;

  /** When the Xtra import last wrote this row. */
  @Prop({ type: Date, default: null })
  imported_at?: Date | null;

  @Prop({ trim: true })
  created_by?: string;

  @Prop({ trim: true })
  updated_by?: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ShopLinkSchema = SchemaFactory.createForClass(ShopLink);

ShopLinkSchema.index(
  { shop_key: 1 },
  { unique: true, name: SHOP_LINK_KEY_INDEX },
);
// One shop link per Xtra shop, so a repeated or concurrent import cannot add
// the same Involve shop twice.
ShopLinkSchema.index(
  { involve_shop_id: 1 },
  {
    unique: true,
    name: SHOP_LINK_XTRA_SHOP_INDEX,
    partialFilterExpression: {
      source: 'involve_xtra',
      involve_shop_id: { $type: 'number' },
    },
  },
);
ShopLinkSchema.index(
  { marketplace: 1, country: 1, enabled: 1 },
  { name: SHOP_LINK_MARKET_INDEX },
);
ShopLinkSchema.index({ offer_id: 1 }, { name: SHOP_LINK_OFFER_INDEX });
