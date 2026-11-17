import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Brand } from 'src/brand/schemas/brand.schema';
import {
  INVOLVE_CAMPAIGN_SOURCE,
  InvolveCampaign,
} from 'src/involve-xtra/schemas/involve-campaign.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import { countryEligibilityClause } from 'src/utils/country';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import {
  BRAND_PRESENTATION_SELECT,
  SHOP_DETAIL_GATE_FILTER,
} from './home-feed-parent-gate';
import {
  HOME_FEED_COUPON_QUERY_LIMIT,
  HOME_FEED_DEAL_QUERY_LIMIT,
  HOME_FEED_OFFER_QUERY_LIMIT,
  HomeFeedPlainRow,
  HomeFeedPort,
} from './home-feed.port';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';

/**
 * The offer fields one home-feed snapshot reads. Tracking links, destination
 * URLs, commissions and competitor rates are not among them.
 */
const OFFER_POOL_SELECT = [
  '_id',
  'brand_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'source',
  'status',
  'disabled',
  'partner_availability',
  'cashback_allowed',
  'is_global',
  'countries_iso',
  // #3129: the member-rate fields the brand rate reads. The partner's
  // `commissions` are never a shown rate, so they are not selected.
  'commission_store',
  'product_type',
  'logo',
  'logo_desktop',
  'logo_mobile',
  'logo_circle',
  'logo_asset',
  'banner',
  'banner_mobile',
  'banner_asset',
].join(' ');

/**
 * `code` and `code_enabled` are read only to derive `hasCode`. `link` is not
 * selected.
 */
const COUPON_POOL_SELECT = [
  '_id',
  'name',
  'offer_id',
  'code',
  'code_enabled',
  'start_date',
  'end_date',
  'start_time',
  'end_time',
  'min_spend',
  'min_spend_currency',
  'discount',
  'discount_type',
  'discount_currency',
  'quantity',
  'quantity_used',
  'unlimited_amount_enabled',
  'disabled',
].join(' ');

/** `voucherCode` is read only to derive `hasCode`. `trackingLink` is never read. */
const DEAL_POOL_SELECT = [
  '_id',
  'source',
  'country',
  'active',
  'offerId',
  'campaignName',
  'voucherCode',
  'bannerImageUrl',
  'dateStart',
  'dateEnd',
].join(' ');

/**
 * `HomeFeedPort` on MongoDB (#6463 Part 4). The four reads are the ones
 * `HomeFeedService` sent before the move: the same filters, selects, sorts
 * and limits. A store error is rethrown.
 */
@Injectable()
export class MongoHomeFeedAdapter extends HomeFeedPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(Coupon.name) private readonly couponModel: Model<Coupon>,
    @InjectModel(InvolveCampaign.name)
    private readonly campaignModel: Model<InvolveCampaign>,
  ) {
    super();
  }

  async findParentOffers(market: string): Promise<HomeFeedPlainRow[]> {
    const countryClause = countryEligibilityClause(market);
    const rows = await this.offerModel
      .find({
        ...ACTIVE_OFFER_FILTER,
        // The shop-detail gate (`OfferService.findOne`): the card opens
        // `/shop/{brandId}`, which 404s manual rows and unmintable triples.
        ...SHOP_DETAIL_GATE_FILTER,
        // Always present for an ISO-2 market. `$and` because the clause is an
        // `$or`, which must never be spread beside another one.
        ...(countryClause ? { $and: [countryClause] } : {}),
      } as never)
      .select(OFFER_POOL_SELECT)
      .sort({ _id: 1 })
      .limit(HOME_FEED_OFFER_QUERY_LIMIT)
      .lean()
      .exec();
    return plainRows(rows);
  }

  async findBrandsByIds(ids: readonly string[]): Promise<HomeFeedPlainRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.brandModel
      .find({ _id: { $in: [...ids] }, disabled: { $ne: true } } as never)
      .select(BRAND_PRESENTATION_SELECT)
      .lean()
      .exec();
    return plainRows(rows);
  }

  async findCouponsForParents(
    parentIds: readonly string[],
    now: Date,
  ): Promise<HomeFeedPlainRow[]> {
    if (parentIds.length === 0) return [];
    // `coupons.offer_id` is an ObjectId path (#2867), so Mongoose casts both
    // spellings below to the same ObjectId, and the hex entries add nothing
    // on that path. The filter still carries both, which is the query the
    // service sent before this move.
    const rows = await this.couponModel
      .find({
        archived_at: { $exists: false },
        disabled: { $ne: true },
        offer_id: {
          $in: [...parentIds.map((id) => new Types.ObjectId(id)), ...parentIds],
        },
        // A coupon's end date is a Bangkok calendar day ('YYYY-MM-DD...').
        end_date: { $gte: bangkokDayKey(now) },
      } as never)
      .select(COUPON_POOL_SELECT)
      .sort({ end_date: 1, _id: 1 })
      .limit(HOME_FEED_COUPON_QUERY_LIMIT)
      .lean()
      .exec();
    return plainRows(rows);
  }

  async findDealsForParents(
    parentIds: readonly string[],
    xtraCountry: string,
    now: Date,
    horizon: Date,
  ): Promise<HomeFeedPlainRow[]> {
    if (parentIds.length === 0) return [];
    const rows = await this.campaignModel
      .find({
        source: INVOLVE_CAMPAIGN_SOURCE,
        country: xtraCountry,
        active: true,
        // Deals without a resolved parent offer are dropped by the `$in`.
        offerId: { $in: [...parentIds] },
        $and: [
          { $or: [{ dateEnd: null }, { dateEnd: { $gte: horizon } }] },
          { $or: [{ dateStart: null }, { dateStart: { $lte: now } }] },
        ],
      } as never)
      .select(DEAL_POOL_SELECT)
      .sort({ dateEnd: 1, _id: 1 })
      .limit(HOME_FEED_DEAL_QUERY_LIMIT)
      .lean()
      .exec();
    return plainRows(rows);
  }
}

/** The home-feed port, on MongoDB, for the offer module's providers. */
export const HOME_FEED_PORT_PROVIDER: Provider = {
  provide: HomeFeedPort,
  useClass: MongoHomeFeedAdapter,
};

function plainRows(rows: unknown): HomeFeedPlainRow[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => plainValue(row) as HomeFeedPlainRow);
}

/**
 * Lean rows carry ObjectId instances. The port's rows do not: an identifier
 * leaves as a 24-hex string. Dates stay dates.
 */
function plainValue(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => plainValue(item));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    out[key] = plainValue(item);
  }
  return out;
}
