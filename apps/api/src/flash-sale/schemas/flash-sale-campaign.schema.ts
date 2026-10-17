import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_REF_KINDS,
  FLASH_SALE_SUBTITLE_MAX_LENGTH,
  FLASH_SALE_TITLE_MAX_LENGTH,
  type FlashSaleRefKind,
  type FlashSaleAppearance,
  validateFlashSaleAppearance,
} from '@gogocash/contracts';

export const FLASH_SALE_CAMPAIGN_COLLECTION = 'flash_sale_campaigns';

/**
 * One curated item: a pointer to an existing `coupons` or `offers` row. Only
 * the reference is stored; every value the member sees is read from the live
 * row and re-checked on each public read, so a campaign can never show a
 * price or value that differs from the catalogue.
 */
@Schema({ _id: false })
export class FlashSaleCampaignItem {
  @Prop({ type: String, required: true, enum: [...FLASH_SALE_REF_KINDS] })
  kind: FlashSaleRefKind;

  // The SchemaType, not `Types.ObjectId` (the value class): unambiguous across
  // module copies, so the path is always cast and stored as an ObjectId.
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  ref_id: Types.ObjectId;

  /** Display order, 0-based; the admin array order. */
  @Prop({ type: Number, required: true, min: 0, max: FLASH_SALE_MAX_ITEMS - 1 })
  position: number;
}

const FlashSaleCampaignItemSchema = SchemaFactory.createForClass(
  FlashSaleCampaignItem,
);

/**
 * A time-boxed, admin-curated Flash Sale for one market (plan D10).
 *
 * New collection, expand-only. `starts_at`/`ends_at` are instants (UTC `Date`);
 * the admin editor labels the market timezone and sends an explicit offset, so
 * nothing here depends on the server's local zone. The half-open window
 * `[starts_at, ends_at)` is what "live" and "overlap" mean everywhere.
 *
 * autoIndex stays on: this is a new empty collection, and the index below is
 * what the unauthenticated read hits on every cache miss.
 */
@Schema({ timestamps: true, collection: FLASH_SALE_CAMPAIGN_COLLECTION })
export class FlashSaleCampaignRecord {
  @Prop({
    type: MongooseSchema.Types.Mixed,
    required: false,
    validate: (value: unknown) => validateFlashSaleAppearance(value).ok,
  })
  appearance?: FlashSaleAppearance | null;

  /** ISO 3166-1 alpha-2, upper case, registered in the market registry. */
  @Prop({ type: String, required: true, match: /^[A-Z]{2}$/ })
  market: string;

  @Prop({
    type: String,
    required: true,
    trim: true,
    maxlength: FLASH_SALE_TITLE_MAX_LENGTH,
  })
  title: string;

  /** The one-line promise on the bar, or null for the app's fallback copy. */
  @Prop({
    type: String,
    required: false,
    default: null,
    maxlength: FLASH_SALE_SUBTITLE_MAX_LENGTH,
  })
  subtitle: string | null;

  @Prop({ type: Date, required: true })
  starts_at: Date;

  @Prop({ type: Date, required: true })
  ends_at: Date;

  @Prop({ type: Boolean, required: true, default: false })
  enabled: boolean;

  @Prop({ type: [FlashSaleCampaignItemSchema], default: [] })
  items: FlashSaleCampaignItem[];

  /** Admin id (`req.user.sub`) that created the campaign. */
  @Prop({ type: String, required: true })
  created_by: string;

  /** Admin id of the last write. */
  @Prop({ type: String, required: true })
  updated_by: string;
}

export const FlashSaleCampaignRecordSchema = SchemaFactory.createForClass(
  FlashSaleCampaignRecord,
);

FlashSaleCampaignRecordSchema.index(
  { market: 1, enabled: 1, starts_at: 1, ends_at: 1 },
  { name: 'flash_sale_market_window' },
);
