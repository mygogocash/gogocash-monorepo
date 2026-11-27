import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FLASH_SALE_UPCOMING_LEAD_HOURS } from '@gogocash/contracts';
import { Model, Types } from 'mongoose';

import { Brand } from 'src/brand/schemas/brand.schema';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import {
  BRAND_PRESENTATION_SELECT,
  SHOP_DETAIL_GATE_FILTER,
} from 'src/offer/home-feed-parent-gate';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { countryEligibilityClause } from 'src/utils/country';

import {
  FLASH_SALE_COUPON_SELECT,
  FLASH_SALE_OFFER_SELECT,
} from './flash-sale-items';
import {
  type FlashSaleCampaignInsert,
  type FlashSaleCampaignReplace,
  FlashSalePort,
  type FlashSaleRow,
} from './flash-sale.port';
import { FlashSaleCampaignRecord } from './schemas/flash-sale-campaign.schema';
import { FlashSaleMarketLock } from './schemas/flash-sale-market-lock.schema';

const UPCOMING_LEAD_MS = FLASH_SALE_UPCOMING_LEAD_HOURS * 3_600_000;

/**
 * Copies a stored value into a plain row. Walks arrays by index: a Mongoose
 * array's own `map` returns another document array and recurses until the
 * stack overflows. ObjectIds become hex. Dates stay dates.
 */
function plain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) out.push(plain(value[i]));
    return out;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function row(value: unknown): FlashSaleRow {
  return plain(value) as FlashSaleRow;
}

function objectIds(ids: readonly string[]): Types.ObjectId[] {
  return ids.map((id) => new Types.ObjectId(id));
}

/**
 * `FlashSalePort` on MongoDB (#6396 Part 6). The only file of the flash-sale
 * module that holds the campaign, lock, coupon, offer, and brand models.
 * Each method is the query the service sent before the move.
 */
@Injectable()
export class MongoFlashSaleAdapter extends FlashSalePort {
  constructor(
    @InjectModel(FlashSaleCampaignRecord.name)
    private readonly campaigns: Model<FlashSaleCampaignRecord>,
    @InjectModel(Coupon.name)
    private readonly coupons: Model<Coupon>,
    @InjectModel(Offer.name)
    private readonly offers: Model<Offer>,
    @InjectModel(Brand.name)
    private readonly brands: Model<Brand>,
    @InjectModel(FlashSaleMarketLock.name)
    private readonly locks: Model<FlashSaleMarketLock>,
  ) {
    super();
  }

  async listCampaigns(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<FlashSaleRow[]> {
    const found = await this.campaigns
      .find(filter)
      .sort({ starts_at: -1, _id: -1 })
      .limit(limit)
      .lean()
      .exec();
    return found.map((doc) => row(doc));
  }

  async findCampaignById(
    id: string,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null> {
    const found = await this.campaigns
      .findById(new Types.ObjectId(id))
      .session(mongoSessionOf(tx))
      .lean()
      .exec();
    return found ? row(found) : null;
  }

  async insertCampaign(
    doc: FlashSaleCampaignInsert,
    tx: TransactionToken,
  ): Promise<FlashSaleRow> {
    const createdList = await this.campaigns.create(
      [
        {
          market: doc.market,
          title: doc.title,
          subtitle: doc.subtitle,
          ...(doc.appearance !== undefined
            ? { appearance: doc.appearance }
            : {}),
          starts_at: doc.starts_at,
          ends_at: doc.ends_at,
          enabled: doc.enabled,
          items: doc.items.map((item) => ({
            kind: item.kind,
            ref_id: new Types.ObjectId(item.ref_id),
            position: item.position,
          })),
          created_by: doc.created_by,
          updated_by: doc.updated_by,
        },
      ] as never,
      { session: mongoSessionOf(tx) },
    );
    const created = createdList[0];
    if (!created) throw new Error('flash sale insert returned no row');
    return row(created.toObject());
  }

  async replaceCampaign(
    id: string,
    market: string,
    set: FlashSaleCampaignReplace,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null> {
    const items = Array.isArray(set.items)
      ? set.items.map((item) => {
          const ref = item as {
            kind: string;
            ref_id: string;
            position: number;
          };
          return {
            kind: ref.kind,
            ref_id: new Types.ObjectId(ref.ref_id),
            position: ref.position,
          };
        })
      : set.items;
    const found = await this.campaigns
      .findOneAndUpdate(
        { _id: new Types.ObjectId(id), market },
        { $set: { ...set, items } },
        {
          session: mongoSessionOf(tx),
          returnDocument: 'after',
          runValidators: true,
        },
      )
      .lean()
      .exec();
    return found ? row(found) : null;
  }

  async deleteCampaign(
    id: string,
    market: string,
    tx: TransactionToken,
  ): Promise<number> {
    const { deletedCount } = await this.campaigns
      .deleteOne(
        { _id: new Types.ObjectId(id), market },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return deletedCount;
  }

  async findEnabledOverlap(
    market: string,
    startsAt: Date,
    endsAt: Date,
    excludeId: string | undefined,
    tx: TransactionToken,
  ): Promise<FlashSaleRow | null> {
    const found = await this.campaigns
      .findOne({
        market,
        enabled: true,
        starts_at: { $lt: endsAt },
        ends_at: { $gt: startsAt },
        ...(excludeId ? { _id: { $ne: new Types.ObjectId(excludeId) } } : {}),
      })
      .select('_id title starts_at ends_at')
      .session(mongoSessionOf(tx))
      .lean()
      .exec();
    return found ? row(found) : null;
  }

  async provisionMarketLock(market: string): Promise<void> {
    await this.locks
      .updateOne(
        { _id: market },
        { $setOnInsert: { rev: 0 } },
        { upsert: true },
      )
      .exec();
  }

  async bumpMarketLock(market: string, tx: TransactionToken): Promise<void> {
    await this.locks
      .updateOne(
        { _id: market },
        { $inc: { rev: 1 } },
        { session: mongoSessionOf(tx), upsert: true },
      )
      .exec();
  }

  async findAdminCoupons(ids: readonly string[]): Promise<FlashSaleRow[]> {
    const found = await this.coupons
      .find({
        _id: { $in: objectIds(ids) },
        archived_at: { $exists: false },
      })
      .select('_id offer_id')
      .lean()
      .exec();
    return found.map((doc) => row(doc));
  }

  async findAdminOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]> {
    const found = await this.offers
      .find({
        _id: { $in: objectIds(ids) },
        $and: [countryEligibilityClause(market)],
      })
      .select('_id source offer_id merchant_id')
      .lean()
      .exec();
    return found.map((doc) => row(doc));
  }

  async findCurrentCampaign(
    market: string,
    now: Date,
  ): Promise<FlashSaleRow | null> {
    const found = await this.campaigns
      .findOne({
        market,
        enabled: true,
        ends_at: { $gt: now },
        starts_at: { $lte: new Date(now.getTime() + UPCOMING_LEAD_MS) },
      })
      .sort({ starts_at: 1, _id: 1 })
      .lean()
      .exec();
    return found ? row(found) : null;
  }

  async findPublicCoupons(ids: readonly string[]): Promise<FlashSaleRow[]> {
    const found = await this.coupons
      .find({
        _id: { $in: objectIds(ids) },
        archived_at: { $exists: false },
      })
      .select(FLASH_SALE_COUPON_SELECT)
      .lean()
      .exec();
    return found.map((doc) => row(doc));
  }

  async findPublicOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]> {
    const found = await this.offers
      .find({
        _id: { $in: objectIds(ids) },
        ...ACTIVE_OFFER_FILTER,
        ...SHOP_DETAIL_GATE_FILTER,
        $and: [countryEligibilityClause(market)],
      } as never)
      .select(FLASH_SALE_OFFER_SELECT)
      .lean()
      .exec();
    return found.map((doc) => row(doc));
  }

  async findLinkedBrands(ids: readonly string[]): Promise<FlashSaleRow[]> {
    const found = await this.brands
      .find({ _id: { $in: objectIds(ids) }, disabled: { $ne: true } })
      .select(BRAND_PRESENTATION_SELECT)
      .lean()
      .exec();
    return found.map((doc) => row(doc));
  }
}

/** The flash-sale port, on MongoDB, for the module's providers. */
export const FLASH_SALE_PORT_PROVIDER: Provider = {
  provide: FlashSalePort,
  useClass: MongoFlashSaleAdapter,
};
