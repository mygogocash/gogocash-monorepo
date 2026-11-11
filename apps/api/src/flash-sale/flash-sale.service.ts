import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  FLASH_SALE_MAX_ITEMS,
  FLASH_SALE_REF_KINDS,
  FLASH_SALE_UPCOMING_LEAD_HOURS,
  parseIso2,
  normalizeFlashSaleAppearance,
  type FlashSaleCampaign,
  type FlashSaleCurrentResponse,
  type FlashSaleItem,
  type FlashSaleRefKind,
  type FlashSaleStatus,
} from '@gogocash/contracts';

import { Brand } from 'src/brand/schemas/brand.schema';
import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import {
  BRAND_PRESENTATION_SELECT,
  SHOP_DETAIL_GATE_FILTER,
  passesShopDetailGate,
} from 'src/offer/home-feed-parent-gate';
import {
  couponBangkokBoundary,
  isPublicCouponEligible,
} from 'src/offer/public-coupon-eligibility';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { countryEligibilityClause } from 'src/utils/country';

import { isFlashSaleEnabled } from './flash-sale-enabled';
import {
  FLASH_SALE_COUPON_SELECT,
  FLASH_SALE_OFFER_SELECT,
  objectIdHex,
  toBrandFlashSaleItem,
  toCouponFlashSaleItem,
} from './flash-sale-items';
import { FlashSaleCampaignRecord } from './schemas/flash-sale-campaign.schema';

/** Plan: "Cached in process for 30s per market." */
const CACHE_TTL_MS = 30_000;
const UPCOMING_LEAD_MS = FLASH_SALE_UPCOMING_LEAD_HOURS * 3_600_000;
/** Old clients and a blank query read the home market, like the CMS reads. */
const DEFAULT_MARKET = 'TH';

type Row = Record<string, unknown>;

type StoredCampaign = {
  appearance?: unknown;
  _id: unknown;
  title?: unknown;
  subtitle?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  items?: unknown;
};

type CacheEntry = {
  computedAt: number;
  /**
   * Never later than the next status boundary (startsAt or endsAt), nor than
   * the end of any coupon the answer lists.
   */
  expiresAt: number;
  status: FlashSaleStatus;
  campaign: FlashSaleCampaign | null;
};

type ItemRef = { kind: FlashSaleRefKind; id: Types.ObjectId };

type LiveItems = {
  items: FlashSaleItem[];
  /**
   * The first instant a listed coupon stops being eligible (its inclusive
   * Bangkok end + 1 ms), or null when no coupon is listed. The cache entry
   * must not outlive it, or a coupon that ended at Bangkok midnight would
   * stay on the bar for the rest of the 30 s TTL.
   */
  firstCouponExpiryMs: number | null;
};

function validDate(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value
    : null;
}

function isRefKind(value: unknown): value is FlashSaleRefKind {
  return (
    typeof value === 'string' &&
    (FLASH_SALE_REF_KINDS as readonly string[]).includes(value)
  );
}

/** Stored item refs in display order, dropping anything malformed. */
function itemRefs(items: unknown): ItemRef[] {
  if (!Array.isArray(items)) return [];
  return items
    .map((raw: unknown, index) => {
      const item = (raw ?? {}) as Row;
      const hex = objectIdHex(item.ref_id);
      const position = Number(item.position);
      return {
        kind: item.kind,
        hex,
        order: Number.isFinite(position) ? position : index,
        index,
      };
    })
    .filter(
      (item): item is typeof item & { kind: FlashSaleRefKind; hex: string } =>
        isRefKind(item.kind) && item.hex !== null,
    )
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map((item) => ({ kind: item.kind, id: new Types.ObjectId(item.hex) }));
}

function uniqueIds(ids: Types.ObjectId[]): Types.ObjectId[] {
  const seen = new Map<string, Types.ObjectId>();
  for (const id of ids) seen.set(id.toHexString(), id);
  return [...seen.values()];
}

/**
 * Public Flash Sale read (`GET /flash-sale/current`, plan D10): the one bar
 * pinned above the v2 tab bar and the `/flash-sale` page both render this.
 *
 * - Server clock only. `serverNow` is always present so the app can run its
 *   countdown on the server's time, including in the flag-off body.
 * - A campaign is readable from `starts_at − 12h` (`upcoming`, no items) and
 *   is `live` over the half-open window `[starts_at, ends_at)`.
 * - Items are re-checked on every uncached read: coupons through the shared
 *   `isPublicCouponEligible` rule under an active, in-market parent offer;
 *   brands through `ACTIVE_OFFER_FILTER` plus the market clause. Every card
 *   opens `/shop/{brandId}`, so the parent must also pass the shop-detail gate
 *   the home feed uses (`home-feed-parent-gate.ts`). Zero surviving items is
 *   `none` — the bar never promises an empty sale.
 * - Items carry no tracking link, destination or voucher code, and their
 *   media goes through the Brand presentation, so only media-host URLs reach
 *   the payload (`flash-sale-items.ts`).
 */
@Injectable()
export class FlashSaleService {
  private readonly logger = new Logger(FlashSaleService.name);

  /**
   * Per-market answer cache. Keys are validated ISO-2 codes only, so the map
   * is bounded (at most 26² entries) no matter what callers send.
   */
  private readonly cache = new Map<string, CacheEntry>();

  /**
   * One database read per market at a time: concurrent misses (a burst at
   * cache expiry) share the same promise instead of each querying Mongo.
   */
  private readonly inflight = new Map<string, Promise<CacheEntry>>();

  constructor(
    @InjectModel(FlashSaleCampaignRecord.name)
    private readonly campaignModel: Model<FlashSaleCampaignRecord>,
    @InjectModel(Coupon.name)
    private readonly couponModel: Model<Coupon>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name)
    private readonly brandModel: Model<Brand>,
  ) {}

  /**
   * `now` and `env` are injectable so the clock boundaries and the kill switch
   * are testable without faking globals.
   */
  async getCurrent(
    country: string | undefined,
    now: Date = new Date(),
    env: NodeJS.Dict<string> = process.env,
  ): Promise<FlashSaleCurrentResponse> {
    const serverNow = now.toISOString();
    const none: FlashSaleCurrentResponse = {
      status: 'none',
      serverNow,
      campaign: null,
    };
    if (!isFlashSaleEnabled(env)) return none;

    const market = this.publicMarket(country);
    if (!market) return none;

    const entry = await this.entryFor(market, now);
    return { status: entry.status, serverNow, campaign: entry.campaign };
  }

  /**
   * Drop a market's cached answer (called after an admin write). A read
   * already in flight for the market is detached, so its now-stale result is
   * returned to its own callers but never cached.
   */
  invalidate(market: string): void {
    this.cache.delete(market);
    this.inflight.delete(market);
  }

  private entryFor(market: string, now: Date): Promise<CacheEntry> {
    const nowMs = now.getTime();
    const cached = this.cache.get(market);
    if (cached && nowMs < cached.expiresAt && nowMs >= cached.computedAt) {
      return Promise.resolve(cached);
    }
    const pending = this.inflight.get(market);
    if (pending) return pending;

    const read: Promise<CacheEntry> = this.compute(market, now)
      .then((entry) => {
        // Only a read that is still the current one may populate the cache.
        if (this.inflight.get(market) === read) this.cache.set(market, entry);
        return entry;
      })
      .finally(() => {
        if (this.inflight.get(market) === read) this.inflight.delete(market);
      });
    this.inflight.set(market, read);
    return read;
  }

  /**
   * Blank or omitted -> the home market. Anything that is not an ISO-2 code
   * -> null (answered `none` with no query). Never folds one market into
   * another: a campaign is scoped to exactly the market it was saved for.
   */
  private publicMarket(country: string | undefined): string | null {
    if (country === undefined || country.trim() === '') return DEFAULT_MARKET;
    return parseIso2(country) ?? null;
  }

  private async compute(market: string, now: Date): Promise<CacheEntry> {
    const nowMs = now.getTime();
    const ttlEnd = nowMs + CACHE_TTL_MS;
    const noneEntry = (expiresAt = ttlEnd): CacheEntry => ({
      computedAt: nowMs,
      expiresAt,
      status: 'none',
      campaign: null,
    });

    const doc = (await this.campaignModel
      .findOne({
        market,
        enabled: true,
        ends_at: mongoose.trusted({ $gt: now }),
        starts_at: mongoose.trusted({
          $lte: new Date(nowMs + UPCOMING_LEAD_MS),
        }),
      })
      // Overlaps are refused on write; if a race ever let two through, the
      // earliest start wins deterministically.
      .sort({ starts_at: 1, _id: 1 })
      .lean()
      .exec()) as StoredCampaign | null;
    if (!doc) return noneEntry();

    const startsAt = validDate(doc.starts_at);
    const endsAt = validDate(doc.ends_at);
    const id = objectIdHex(doc._id);
    const title = typeof doc.title === 'string' ? doc.title.trim() : '';
    if (!startsAt || !endsAt || !id || !title) return noneEntry();

    const startMs = startsAt.getTime();
    const endMs = endsAt.getTime();
    // Re-assert the window in code, not only in the query.
    if (endMs <= nowMs || startMs - nowMs > UPCOMING_LEAD_MS) {
      return noneEntry();
    }

    const base: FlashSaleCampaign = {
      ...(doc.appearance !== undefined
        ? { appearance: normalizeFlashSaleAppearance(doc.appearance) }
        : {}),
      id,
      title,
      subtitle:
        typeof doc.subtitle === 'string' && doc.subtitle.trim()
          ? doc.subtitle.trim()
          : null,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    };

    if (nowMs < startMs) {
      return {
        computedAt: nowMs,
        expiresAt: Math.min(ttlEnd, startMs),
        status: 'upcoming',
        campaign: base,
      };
    }

    const expiresAt = Math.min(ttlEnd, endMs);
    const { items, firstCouponExpiryMs } = await this.liveItems(
      doc.items,
      market,
      now,
    );
    if (items.length === 0) {
      this.logger.warn(
        `flash_sale_live_without_items market=${market} campaign=${id}`,
      );
      return noneEntry(expiresAt);
    }
    return {
      computedAt: nowMs,
      expiresAt:
        firstCouponExpiryMs === null
          ? expiresAt
          : Math.min(expiresAt, firstCouponExpiryMs),
      status: 'live',
      campaign: { ...base, items },
    };
  }

  private async liveItems(
    storedItems: unknown,
    market: string,
    now: Date,
  ): Promise<LiveItems> {
    const refs = itemRefs(storedItems);
    // Fail closed: without a market clause the offer read would be global.
    const marketClause = countryEligibilityClause(market);
    if (refs.length === 0 || !marketClause) {
      return { items: [], firstCouponExpiryMs: null };
    }

    const couponIds = refs
      .filter((ref) => ref.kind === 'coupon')
      .map((ref) => ref.id);
    const coupons = couponIds.length
      ? ((await this.couponModel
          .find({
            _id: mongoose.trusted({ $in: couponIds }),
            archived_at: mongoose.trusted({ $exists: false }),
          })
          .select(FLASH_SALE_COUPON_SELECT)
          .lean()
          .exec()) as unknown as Row[])
      : [];

    const liveCoupons = new Map<string, { row: Row; parent: string }>();
    for (const coupon of coupons) {
      const id = objectIdHex(coupon._id);
      const parent = objectIdHex(coupon.offer_id);
      if (id && parent && isPublicCouponEligible(coupon, now)) {
        liveCoupons.set(id, { row: coupon, parent });
      }
    }

    const offerIds = uniqueIds([
      ...[...liveCoupons.values()].map(
        (coupon) => new Types.ObjectId(coupon.parent),
      ),
      ...refs.filter((ref) => ref.kind === 'offer').map((ref) => ref.id),
    ]);
    const offers = offerIds.length
      ? ((await this.offerModel
          .find({
            _id: mongoose.trusted({ $in: offerIds }),
            ...ACTIVE_OFFER_FILTER,
            ...SHOP_DETAIL_GATE_FILTER,
            $and: [marketClause],
            // `$type: 'number'` is missing from the driver's filter typing.
          } as never)
          .select(FLASH_SALE_OFFER_SELECT)
          .lean()
          .exec()) as unknown as Row[])
      : [];
    const offerById = new Map<string, Row>();
    for (const offer of offers) {
      const id = objectIdHex(offer._id);
      // The query already applies the gate; re-check what a loose read returns.
      if (id && passesShopDetailGate(offer)) offerById.set(id, offer);
    }
    const brandById = await this.linkedBrands([...offerById.values()]);
    const brandOf = (offer: Row): Row | undefined => {
      const brandId = objectIdHex(offer.brand_id);
      return brandId ? brandById.get(brandId) : undefined;
    };

    const items: FlashSaleItem[] = [];
    let firstCouponExpiryMs: number | null = null;
    for (const ref of refs) {
      const hex = ref.id.toHexString();
      let item: FlashSaleItem | null = null;
      if (ref.kind === 'coupon') {
        const coupon = liveCoupons.get(hex);
        const parent = coupon ? offerById.get(coupon.parent) : undefined;
        item =
          coupon && parent
            ? toCouponFlashSaleItem(coupon.row, parent, brandOf(parent))
            : null;
        if (item && coupon) {
          // Eligible means a parseable end, inclusive to the millisecond.
          const end = couponBangkokBoundary(
            coupon.row.end_date,
            coupon.row.end_time,
            true,
          );
          if (end !== null) {
            firstCouponExpiryMs = Math.min(
              firstCouponExpiryMs ?? Number.POSITIVE_INFINITY,
              end + 1,
            );
          }
        }
      } else {
        const offer = offerById.get(hex);
        item = offer ? toBrandFlashSaleItem(offer, brandOf(offer)) : null;
      }
      if (item) items.push(item);
      if (items.length >= FLASH_SALE_MAX_ITEMS) break;
    }
    return { items, firstCouponExpiryMs };
  }

  /**
   * The enabled Brands the offers link to, keyed by hex id: the source of the
   * card's media-host logo and cover (same read as the home feed).
   */
  private async linkedBrands(offers: Row[]): Promise<Map<string, Row>> {
    const brandIds = uniqueIds(
      offers
        .map((offer) => objectIdHex(offer.brand_id))
        .filter((hex): hex is string => hex !== null)
        .map((hex) => new Types.ObjectId(hex)),
    );
    const brandById = new Map<string, Row>();
    if (brandIds.length === 0) return brandById;
    const brands = (await this.brandModel
      .find({
        _id: mongoose.trusted({ $in: brandIds }),
        disabled: mongoose.trusted({ $ne: true }),
      })
      .select(BRAND_PRESENTATION_SELECT)
      .lean()
      .exec()) as unknown as Row[];
    for (const brand of brands) {
      const id = objectIdHex(brand._id);
      if (id) brandById.set(id, brand);
    }
    return brandById;
  }
}
