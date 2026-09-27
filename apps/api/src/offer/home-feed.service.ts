import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  HOME_FEED_CURSOR_VERSION,
  HOME_FEED_INTERLEAVE_PATTERN,
  HOME_FEED_MAX_OFFSET,
  HOME_FEED_SNAPSHOT_TTL_MS,
  clampHomeFeedLimit,
  decodeHomeFeedCursor,
  encodeHomeFeedCursor,
  homeFeedSnapshotBucket,
  isDisplayablePromoValue,
  parseIso2,
  type EngagementMoney,
  type EngagementPromoValue,
  type HomeFeedBrandItem,
  type HomeFeedCouponItem,
  type HomeFeedCursor,
  type HomeFeedDealItem,
  type HomeFeedItem,
  type HomeFeedItemKind,
  type HomeFeedResponse,
} from '@gogocash/contracts';
import { Model } from 'mongoose';
import { projectIntegrationWithBrandPresentation } from 'src/brand/brand-presentation';
import { Brand } from 'src/brand/schemas/brand.schema';
import { resolveXtraMarketCountry } from 'src/involve-xtra/involve-xtra.markets';
import {
  INVOLVE_CAMPAIGN_SOURCE,
  InvolveCampaign,
} from 'src/involve-xtra/schemas/involve-campaign.schema';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  countryEligibilityClause,
  countryIsoInTokens,
  toIso2Server,
} from 'src/utils/country';
import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import type { HomeFeedQueryDto } from './dto/home-feed-query.dto';
import {
  BRAND_PRESENTATION_SELECT,
  SHOP_DETAIL_GATE_FILTER,
  passesShopDetailGate,
} from './home-feed-parent-gate';
import {
  couponBangkokBoundary,
  isPublicCouponEligible,
  parseBoolean,
  parseOptionalNumber,
} from './public-coupon-eligibility';
import { Coupon } from './schemas/coupon.schema';
import { Offer } from './schemas/offer.schema';
import { resolveOfferCashbackLabel } from './top-brand.contract';

/**
 * "More from GoGoCash": `GET /offer/home-feed` (plan D9, contract in
 * `@gogocash/contracts` `home-feed.ts`).
 *
 * The server composes one market-scoped list from three pools — live brand
 * coupons, Involve voucher/deal campaigns and brands — interleaves them in
 * `HOME_FEED_INTERLEAVE_PATTERN`, and serves it in pages from an in-process
 * snapshot rebuilt per `(market, 5-minute bucket)`.
 *
 * Every card opens `/shop/{brandId}`, so a row is served only when its parent
 * offer is one the shop page itself would open: live (`ACTIVE_OFFER_FILTER`),
 * mintable (the `findOne` gate) and eligible in the requested market
 * (`countryEligibilityClause`). Coupons and deals inherit the market from that
 * parent. Each pool query carries those filters, and the rows are re-checked in
 * memory as well, so a stale index or a loose query can never put another
 * market's row, or a dead brand, on a card.
 *
 * Items carry display data only. The projections never select tracking links,
 * destination URLs or competitor rates, voucher codes are read only to derive
 * `hasCode`, and every image is either the brand's own media-host asset or an
 * https campaign banner.
 */

export const HOME_FEED_ENABLED_ENV = 'HOME_FEED_ENABLED';

/**
 * Server kill switch. Ships dark: only the exact string `"1"` turns the feed
 * on. Read per request, so flipping the env rolls back without a deploy.
 */
export function isHomeFeedEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[HOME_FEED_ENABLED_ENV] === '1';
}

/**
 * The most items one snapshot holds. The client stops at 60 and hops past at
 * most two fully-deduped pages, so 120 covers every honest cursor.
 */
const HOME_FEED_SNAPSHOT_MAX_ITEMS = 120;

/**
 * Query caps. The live catalogue is a few hundred offers and well under fifty
 * coupons, so these never bite today; they bound a public read that has no
 * operator between the catalogue and the response.
 */
const OFFER_POOL_QUERY_LIMIT = 500;
const COUPON_POOL_QUERY_LIMIT = 200;
const DEAL_POOL_QUERY_LIMIT = 200;

/** Distinct market snapshots kept in memory (oldest evicted first). */
const SNAPSHOT_CACHE_MAX_MARKETS = 64;

/** Markets are ISO-2; an absent or blank country is Thailand (M0.5). */
const DEFAULT_FEED_MARKET = 'TH';

const TITLE_MAX_CHARS = 160;
const IMAGE_URL_MAX_CHARS = 2048;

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
  'is_global',
  'countries_iso',
  'commission_store',
  'commissions',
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
 * `code` and `code_enabled` are read only to derive `hasCode`; the rest is what
 * `isPublicCouponEligible` and the item mapping need. `link` is not selected.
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

/** `voucherCode` is read only to derive `hasCode`; `trackingLink` is never read. */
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

type LeanRow = Record<string, any>;

interface ParentBrand {
  brandId: string;
  brandName: string;
  logoUrl: string | null;
  imageUrl: string | null;
  cashbackRate: string | null;
  cashbackPercent: number | null;
  /** Collapses per-market variants of one brand in the brand pool. */
  dedupeKey: string;
}

interface HomeFeedSnapshot {
  bucket: number;
  builtAt: string;
  items: readonly HomeFeedItem[];
}

interface Ranked<T> {
  item: T;
  /** Primary sort key; `null` sorts last. */
  rank: number | null;
}

/** The flag-off body, and the answer for a country that names no market. */
function emptyResponse(): HomeFeedResponse {
  return { items: [], nextCursor: null, snapshotAt: null };
}

/**
 * Round-robin the pools in `HOME_FEED_INTERLEAVE_PATTERN`, up to `max` items.
 * An exhausted pool is skipped, so the remaining kinds keep their relative
 * pattern order instead of leaving gaps.
 */
export function interleaveHomeFeedPools<T>(
  pools: Readonly<Record<HomeFeedItemKind, readonly T[]>>,
  max: number,
): T[] {
  const next: Record<HomeFeedItemKind, number> = {
    coupon: 0,
    deal: 0,
    brand: 0,
  };
  const out: T[] = [];
  while (out.length < max) {
    let progressed = false;
    for (const kind of HOME_FEED_INTERLEAVE_PATTERN) {
      if (out.length >= max) break;
      const pool = pools[kind];
      if (next[kind] < pool.length) {
        out.push(pool[next[kind]]);
        next[kind] += 1;
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return out;
}

/**
 * The market a request is scoped to: ISO-2 from any spelling, `TH` when the
 * country is absent or blank, and `null` for text that names no country, which
 * gets an empty page rather than another market's rows.
 */
function resolveFeedMarket(country: string | undefined): string | null {
  if (!country?.trim()) return DEFAULT_FEED_MARKET;
  return parseIso2(toIso2Server(country)) ?? null;
}

function idOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const id = String(value);
  return /^[a-f0-9]{24}$/i.test(id) ? id.toLowerCase() : null;
}

function boundedText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const chars = Array.from(trimmed);
  return chars.length > TITLE_MAX_CHARS
    ? chars.slice(0, TITLE_MAX_CHARS).join('').trimEnd()
    : trimmed;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** An https URL with no credentials, or `null`. */
function safeHttpsImageUrl(value: unknown): string | null {
  const text = nonEmpty(value);
  if (!text || text.length > IMAGE_URL_MAX_CHARS) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function isoCurrency(value: unknown): string | null {
  const text = nonEmpty(value)?.toUpperCase();
  return text && /^[A-Z]{3}$/.test(text) ? text : null;
}

/**
 * A plain decimal with at most two fractional digits -> integer hundredths,
 * parsed from the digits rather than through binary floating point. Commas are
 * read as thousands separators. Anything else (exponents, three decimals,
 * words, zero or negative) is `null`.
 */
function decimalToMinor(value: unknown): number | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim().replace(/,/g, '');
  } else {
    return null;
  }
  const match = text.match(/^(\d{1,12})(?:\.(\d{1,2}))?$/);
  if (!match) return null;
  const minor =
    Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

function couponPromoValue(coupon: LeanRow): EngagementPromoValue | null {
  let value: EngagementPromoValue | null = null;
  if (coupon.discount_type === 'percent') {
    const percent = parseOptionalNumber(coupon.discount);
    value = percent === null ? null : { type: 'percent', percent };
  } else if (coupon.discount_type === 'cash') {
    const amountMinor = decimalToMinor(coupon.discount);
    const currency = isoCurrency(coupon.discount_currency);
    value =
      amountMinor !== null && currency
        ? { type: 'cash', amountMinor, currency }
        : null;
  }
  return isDisplayablePromoValue(value) ? value : null;
}

function couponMinSpend(coupon: LeanRow): EngagementMoney | null {
  const amountMinor = decimalToMinor(coupon.min_spend);
  const currency = isoCurrency(coupon.min_spend_currency);
  return amountMinor !== null && currency ? { amountMinor, currency } : null;
}

/** Same resolution as `pickPublicCoupon`, reduced to a boolean. */
function couponHasCode(coupon: LeanRow): boolean {
  const code = typeof coupon.code === 'string' ? coupon.code.trim() : '';
  const codeEnabled =
    coupon.code_enabled === undefined
      ? Boolean(code)
      : parseBoolean(coupon.code_enabled);
  return codeEnabled && code.length > 0;
}

function instant(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const time =
    value instanceof Date ? value.getTime() : new Date(String(value)).getTime();
  return Number.isFinite(time) ? time : null;
}

/** `rank` ascending (`null` last), then `id` ascending: a total order. */
function sortRanked<T extends { id: string }>(
  rows: Ranked<T>[],
  direction: 1 | -1,
): T[] {
  return rows
    .sort((a, b) => {
      if (a.rank !== b.rank) {
        if (a.rank === null) return 1;
        if (b.rank === null) return -1;
        return (a.rank - b.rank) * direction;
      }
      return a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0;
    })
    .map((row) => row.item);
}

function parsePercentLabel(label: string | null): number | null {
  const value = label ? Number(label.replace(/%$/, '')) : Number.NaN;
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * The in-memory half of the parent-offer gate: the same predicates the offer
 * query sends, for rows a loose query or a stale read returned anyway.
 */
function isServableParentOffer(
  offer: LeanRow,
  marketTokens: readonly string[],
): boolean {
  if (offer.disabled === true) return false;
  if (offer.status === 'pending_review' || offer.status === 'rejected') {
    return false;
  }
  if (offer.partner_availability === 'unavailable') return false;
  if (!passesShopDetailGate(offer)) return false;
  if (offer.is_global === true) return true;
  const tokens: unknown[] = Array.isArray(offer.countries_iso)
    ? offer.countries_iso
    : [];
  return tokens.some(
    (token) => typeof token === 'string' && marketTokens.includes(token),
  );
}

@Injectable()
export class HomeFeedService {
  private readonly logger = new Logger(HomeFeedService.name);

  /**
   * One entry per market, holding the build for its current bucket. The
   * promise is stored before it settles so concurrent requests share one
   * build; a failed build is removed so the next request retries.
   */
  private readonly snapshots = new Map<
    string,
    { bucket: number; promise: Promise<HomeFeedSnapshot> }
  >();

  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(Coupon.name) private readonly couponModel: Model<Coupon>,
    @InjectModel(InvolveCampaign.name)
    private readonly campaignModel: Model<InvolveCampaign>,
  ) {}

  /**
   * One page of the feed. Input is validated before the kill switch is read,
   * so a malformed cursor is a 400 whether or not the feed is on, and with the
   * switch off a valid request gets the documented empty body without a query.
   */
  async getPage(
    query: HomeFeedQueryDto,
    now: Date = new Date(),
    env: NodeJS.Dict<string> = process.env,
  ): Promise<HomeFeedResponse> {
    const cursor = this.parseCursor(query.cursor);
    const limit = clampHomeFeedLimit(query.limit);
    if (!isHomeFeedEnabled(env)) return emptyResponse();

    const market = resolveFeedMarket(query.country);
    if (!market) return emptyResponse();

    const snapshot = await this.snapshotFor(market, now);
    // A cursor from an older (or another replica's) bucket continues from its
    // offset against the current snapshot; the offset is all it carries.
    const offset = cursor?.offset ?? 0;
    const items = snapshot.items.slice(offset, offset + limit);
    const nextOffset = offset + items.length;
    const nextCursor =
      items.length > 0 &&
      nextOffset < snapshot.items.length &&
      nextOffset <= HOME_FEED_MAX_OFFSET
        ? encodeHomeFeedCursor({
            v: HOME_FEED_CURSOR_VERSION,
            snap: snapshot.bucket,
            offset: nextOffset,
          })
        : null;
    return { items: [...items], nextCursor, snapshotAt: snapshot.builtAt };
  }

  private parseCursor(raw: string | undefined): HomeFeedCursor | null {
    if (raw === undefined) return null;
    const cursor = decodeHomeFeedCursor(raw);
    if (!cursor) {
      throw new BadRequestException({
        code: 'HOME_FEED_CURSOR_INVALID',
        message: 'The feed cursor is not valid.',
      });
    }
    return cursor;
  }

  private snapshotFor(market: string, now: Date): Promise<HomeFeedSnapshot> {
    const bucket = homeFeedSnapshotBucket(now);
    const cached = this.snapshots.get(market);
    if (cached && cached.bucket === bucket) return cached.promise;

    const promise = this.buildSnapshot(market, bucket, now);
    // Re-insert so Map order is build order, then evict the oldest market.
    this.snapshots.delete(market);
    this.snapshots.set(market, { bucket, promise });
    while (this.snapshots.size > SNAPSHOT_CACHE_MAX_MARKETS) {
      const oldest = this.snapshots.keys().next().value as string;
      this.snapshots.delete(oldest);
    }
    promise.catch((error: unknown) => {
      if (this.snapshots.get(market)?.promise === promise) {
        this.snapshots.delete(market);
      }
      this.logger.warn(
        `home_feed_snapshot_failed market=${market} error=${
          error instanceof Error ? error.name : 'unknown'
        }`,
      );
    });
    return promise;
  }

  private async buildSnapshot(
    market: string,
    bucket: number,
    now: Date,
  ): Promise<HomeFeedSnapshot> {
    // A snapshot lives for up to one TTL. Anything that ends inside that
    // window is left out, so a cached page never shows an expired promotion.
    const horizon = new Date(now.getTime() + HOME_FEED_SNAPSHOT_TTL_MS);
    const parents = await this.loadParentBrands(market);
    const parentIds = [...parents.keys()];

    const [coupons, deals] = parentIds.length
      ? await Promise.all([
          this.loadCouponPool(parents, now, horizon),
          this.loadDealPool(parents, market, now, horizon),
        ])
      : [[], []];
    const brands = this.brandPool(parents);

    const items = interleaveHomeFeedPools<HomeFeedItem>(
      { coupon: coupons, deal: deals, brand: brands },
      HOME_FEED_SNAPSHOT_MAX_ITEMS,
    );
    return { bucket, builtAt: now.toISOString(), items };
  }

  /** Servable parent offers in the market, keyed by offer `_id`. */
  private async loadParentBrands(
    market: string,
  ): Promise<Map<string, ParentBrand>> {
    const marketTokens = countryIsoInTokens(market) ?? [];
    const countryClause = countryEligibilityClause(market);
    const offers = (await this.offerModel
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
      .limit(OFFER_POOL_QUERY_LIMIT)
      .lean()
      .exec()) as unknown as LeanRow[];

    const servable = offers.filter(
      (offer) => idOf(offer._id) && isServableParentOffer(offer, marketTokens),
    );
    const brandIds = [
      ...new Set(
        servable
          .map((offer) => idOf(offer.brand_id))
          .filter((id): id is string => id !== null),
      ),
    ];
    const brandDocs = brandIds.length
      ? ((await this.brandModel
          .find({ _id: { $in: brandIds }, disabled: { $ne: true } } as never)
          .select(BRAND_PRESENTATION_SELECT)
          .lean()
          .exec()) as unknown as LeanRow[])
      : [];
    const brandById = new Map(
      brandDocs.map((brand) => [idOf(brand._id), brand] as const),
    );

    const parents = new Map<string, ParentBrand>();
    for (const offer of servable) {
      const offerId = idOf(offer._id) as string;
      const linkedBrandId = idOf(offer.brand_id);
      const brand = linkedBrandId ? brandById.get(linkedBrandId) : undefined;
      // Keeps only media-host assets: an untrusted partner logo becomes ''.
      const projected = projectIntegrationWithBrandPresentation(
        (brand ?? {}) as Brand,
        offer as unknown as Offer,
      ) as unknown as LeanRow;
      const brandName =
        boundedText(brand?.brand_name) ||
        boundedText(offer.offer_name_display) ||
        boundedText(offer.offer_name);
      if (!brandName) continue;
      const cashbackRate = resolveOfferCashbackLabel(projected) || null;
      parents.set(offerId, {
        brandId: offerId,
        brandName,
        logoUrl: nonEmpty(projected.logo_circle) ?? nonEmpty(projected.logo),
        imageUrl: nonEmpty(projected.banner),
        cashbackRate,
        cashbackPercent: parsePercentLabel(cashbackRate),
        dedupeKey: linkedBrandId
          ? `brand:${linkedBrandId}`
          : `name:${brandName.toLowerCase()}`,
      });
    }
    return parents;
  }

  private async loadCouponPool(
    parents: Map<string, ParentBrand>,
    now: Date,
    horizon: Date,
  ): Promise<HomeFeedCouponItem[]> {
    const rows = (await this.couponModel
      .find({
        archived_at: { $exists: false },
        disabled: { $ne: true },
        offer_id: { $in: [...parents.keys()] },
        // A coupon's end date is a Bangkok calendar day ('YYYY-MM-DD…'), so
        // anything before today cannot be live. Eligibility is still decided
        // below by `isPublicCouponEligible`.
        end_date: { $gte: bangkokDayKey(now) },
      } as never)
      .select(COUPON_POOL_SELECT)
      .sort({ end_date: 1, _id: 1 })
      .limit(COUPON_POOL_QUERY_LIMIT)
      .lean()
      .exec()) as unknown as LeanRow[];

    const ranked: Ranked<HomeFeedCouponItem>[] = [];
    for (const row of rows) {
      const id = idOf(row._id);
      const parentId = idOf(row.offer_id);
      const parent = parentId ? parents.get(parentId) : undefined;
      const title = boundedText(row.name);
      if (!id || !parent || !title) continue;
      // Live now and still live when this snapshot expires.
      if (
        !isPublicCouponEligible(row, now) ||
        !isPublicCouponEligible(row, horizon)
      ) {
        continue;
      }
      const end = couponBangkokBoundary(row.end_date, row.end_time, true);
      ranked.push({
        rank: end,
        item: {
          kind: 'coupon',
          id,
          brandId: parent.brandId,
          brandName: parent.brandName,
          logoUrl: parent.logoUrl,
          imageUrl: parent.imageUrl,
          title,
          value: couponPromoValue(row),
          hasCode: couponHasCode(row),
          minSpend: couponMinSpend(row),
          endsAt: end === null ? null : new Date(end).toISOString(),
        },
      });
    }
    // Soonest-ending first, like the coupon browse.
    return sortRanked(ranked, 1);
  }

  private async loadDealPool(
    parents: Map<string, ParentBrand>,
    market: string,
    now: Date,
    horizon: Date,
  ): Promise<HomeFeedDealItem[]> {
    // Involve Xtra rows are stored under a closed set of market labels; a
    // market outside it has no deals at all, never the default market's.
    const xtraCountry = resolveXtraMarketCountry(market);
    if (!xtraCountry) return [];

    const rows = (await this.campaignModel
      .find({
        source: INVOLVE_CAMPAIGN_SOURCE,
        country: xtraCountry,
        active: true,
        // Deals without a resolved parent offer are dropped by the `$in`.
        offerId: { $in: [...parents.keys()] },
        $and: [
          { $or: [{ dateEnd: null }, { dateEnd: { $gte: horizon } }] },
          { $or: [{ dateStart: null }, { dateStart: { $lte: now } }] },
        ],
      } as never)
      .select(DEAL_POOL_SELECT)
      .sort({ dateEnd: 1, _id: 1 })
      .limit(DEAL_POOL_QUERY_LIMIT)
      .lean()
      .exec()) as unknown as LeanRow[];

    const ranked: Ranked<HomeFeedDealItem>[] = [];
    for (const row of rows) {
      const id = idOf(row._id);
      const parentId = idOf(row.offerId);
      const parent = parentId ? parents.get(parentId) : undefined;
      const title = boundedText(row.campaignName);
      if (!id || !parent || !title) continue;
      if (
        row.source !== INVOLVE_CAMPAIGN_SOURCE ||
        row.country !== xtraCountry ||
        row.active !== true
      ) {
        continue;
      }
      const start = instant(row.dateStart);
      const end = instant(row.dateEnd);
      if (start !== null && start > now.getTime()) continue;
      if (end !== null && end < horizon.getTime()) continue;
      ranked.push({
        rank: end,
        item: {
          kind: 'deal',
          id,
          brandId: parent.brandId,
          brandName: parent.brandName,
          logoUrl: parent.logoUrl,
          imageUrl: safeHttpsImageUrl(row.bannerImageUrl) ?? parent.imageUrl,
          title,
          hasCode: Boolean(nonEmpty(row.voucherCode)),
          endsAt: end === null ? null : new Date(end).toISOString(),
        },
      });
    }
    // Soonest-ending first; open-ended deals last.
    return sortRanked(ranked, 1);
  }

  /** Highest customer cashback first, one card per brand. */
  private brandPool(parents: Map<string, ParentBrand>): HomeFeedBrandItem[] {
    const ranked: Ranked<HomeFeedBrandItem & { dedupeKey: string }>[] = [];
    for (const parent of parents.values()) {
      ranked.push({
        rank: parent.cashbackPercent,
        item: {
          kind: 'brand',
          id: parent.brandId,
          brandId: parent.brandId,
          brandName: parent.brandName,
          logoUrl: parent.logoUrl,
          imageUrl: parent.imageUrl,
          title: parent.brandName,
          cashbackRate: parent.cashbackRate,
          dedupeKey: parent.dedupeKey,
        },
      });
    }
    const seen = new Set<string>();
    const out: HomeFeedBrandItem[] = [];
    for (const { dedupeKey, ...item } of sortRanked(ranked, -1)) {
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      out.push(item);
    }
    return out;
  }
}
