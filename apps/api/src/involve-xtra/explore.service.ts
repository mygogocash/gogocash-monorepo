import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';
import {
  DEFAULT_SYSTEM_FEE_PERCENT,
  resolveMemberRateFeePercent,
  xtraPartnerFractionFloor,
} from 'src/offer/member-rate-rule';
import { countryExactMatchRegex } from 'src/utils/country';

// mongoose 9 does not root-export FilterQuery; the codebase types query filters
// as plain objects. Keep that idiom + cast at the model call sites.
type QueryFilter = Record<string, unknown>;

import { INVOLVE_CAMPAIGN_SOURCE } from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
} from './schemas/involve-shop.schema';
import { InvolveXtraPort } from './involve-xtra.port';
import { resolveXtraMarketCountry } from './involve-xtra.markets';
import {
  orderXtraShopsByMemberRate,
  presentXtraShopRate,
} from './involve-xtra.mappers';
import type {
  ExploreDealsQueryDto,
  ExploreShopsQueryDto,
} from './dto/explore.dto';

const DEFAULT_COUNTRY = 'Thailand';
const DEFAULT_LIMIT = 20;

// REQ-API-3 — display-safe projection only (no source/hash/raw-rate/internal ids
// beyond what the app renders). #3130 — and no `trackingLink`: the raw partner
// link carries no member tag, so anyone could buy through it and no member
// would be credited. Shop Now goes through `POST /involve/xtra-click`, which
// reads the link from the database and adds the member tag. The same fields
// serve `/explore/shops` and saved shops (`GET /saved/shops`).
export const PUBLIC_SHOP_FIELDS =
  'shopId shopName shopType shopLink shopImage shopBanner cashbackRate ' +
  'categoryKey country periodEnd offerId parentOfferName';
// #3130 — no `trackingLink` here either: a deal opens through its parent
// offer's shop page, never the raw partner link.
export const PUBLIC_CAMPAIGN_FIELDS =
  'campaignBannerId offerName campaignName description voucherCode ' +
  'bannerImageUrl categoryKey withBanner dateEnd offerId country';
// Internal only (GoGoLink coverage, #2587 / #3130): a shop row is coverage only
// when it has a link to open, so this read checks that `trackingLink` exists.
// Never return a row read with this projection to a client.
export const XTRA_SHOP_COVERAGE_FIELDS =
  'shopId shopName cashbackRate trackingLink offerId parentOfferName';

/** One Xtra shop row as the GoGoLink coverage check reads it. Internal only. */
export type XtraShopCoverageRow = {
  shopId?: unknown;
  shopName?: unknown;
  cashbackRate?: unknown;
  trackingLink?: unknown;
  offerId?: unknown;
  parentOfferName?: unknown;
};

export interface Envelope<T> {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  data: T[];
}

// Escape user input before using it in a RegExp (no injection).
function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// REQ-DM-6 — a row is servable only when active AND now ≤ periodEnd/dateEnd.
// A missing/absent end date is open-ended.
function activeWindowClause(endField: string, now: Date): QueryFilter {
  return {
    active: true,
    $or: [
      { [endField]: null },
      { [endField]: { $exists: false } },
      { [endField]: { $gte: now } },
    ],
  };
}

// Paging defaults live in one place so a short-circuited empty page and a
// queried page can never disagree on what `page`/`limit` the client asked for.
function resolvePaging(
  pageInput?: number,
  limitInput?: number,
): { page: number; limit: number } {
  return {
    page: pageInput && pageInput > 0 ? pageInput : 1,
    limit: limitInput && limitInput > 0 ? limitInput : DEFAULT_LIMIT,
  };
}

// REQ-API-4 — no results is a 200 with `data: []`, never an error. Used when
// the answer is knowable without a query at all.
function emptyEnvelope(
  pageInput?: number,
  limitInput?: number,
): Envelope<Record<string, unknown>> {
  return {
    ...resolvePaging(pageInput, limitInput),
    total: 0,
    totalPages: 0,
    data: [],
  };
}

/** Servable-shop filter shared by `listShops`, `findShopCoverage`, and `listShopsByIds`. */
export function buildXtraShopFilter(
  query: ExploreShopsQueryDto,
  now: Date,
  feePercent: number = DEFAULT_SYSTEM_FEE_PERCENT,
): QueryFilter {
  const country = query.country?.trim() || DEFAULT_COUNTRY;
  // M2 — match every known spelling of the country, whole-string anchored:
  // the app sends ISO-2 ("VN") while Involve rows store full names
  // ("Vietnam"). The old `^<input>$` exact regex could never match across
  // that spelling gap (same bug class as the 2026-07-10 offer-browse fix).
  const countryRegexSource =
    countryExactMatchRegex(country) ?? `^${escapeRegex(DEFAULT_COUNTRY)}$`;
  const filter: QueryFilter = {
    source: INVOLVE_SHOP_SOURCE,
    marketplace: INVOLVE_SHOP_MARKETPLACE,
    country: new RegExp(countryRegexSource, 'i'),
    ...activeWindowClause('periodEnd', now),
  };
  if (query.shopType) filter.shopType = query.shopType;
  if (query.cashbackMin != null) {
    // `cashbackMin` is a member fraction. The stored field is the partner
    // fraction, so the bound is the lowest partner rate that still shows
    // at least that member rate.
    filter.cashbackRate = {
      $gte: xtraPartnerFractionFloor(query.cashbackMin, feePercent),
    };
  }
  if (query.search?.trim()) {
    filter.shopName = new RegExp(escapeRegex(query.search.trim()), 'i');
  }
  // #503 — scope to one platform brand's shops (brand-detail "Explore more Shops").
  if (query.platformOfferId) {
    filter.offerId = new Types.ObjectId(query.platformOfferId);
  }
  // GoGoLink Option A — exact Shopee shopId from `i.{shopId}.{itemId}` URLs.
  if (query.shopId != null) {
    filter.shopId = query.shopId;
  }
  return filter;
}

/** MongoDB sort spec for `/explore/shops`. */
export function buildXtraShopSort(
  sort?: ExploreShopsQueryDto['sort'],
): Record<string, 1 | -1> {
  if (sort === 'latest') return { syncedAt: -1, _id: 1 };
  if (sort === 'lowest_cashback') return { cashbackRate: 1, _id: 1 };
  return { cashbackRate: -1, _id: 1 };
}

/** Servable-shop filter scoped to the member's saved shop ids. */
export function buildXtraShopByIdsFilter(
  shopIds: readonly number[],
  country: string | undefined,
  now: Date,
  feePercent: number = DEFAULT_SYSTEM_FEE_PERCENT,
): QueryFilter {
  return {
    ...buildXtraShopFilter({ country }, now, feePercent),
    shopId: { $in: [...shopIds] },
  };
}

/** Servable-deal filter for `/explore/deals`, or `null` for unsupported markets. */
export function buildXtraDealFilter(
  query: ExploreDealsQueryDto,
  now: Date,
): QueryFilter | null {
  const market = resolveXtraMarketCountry(
    query.country?.trim() || DEFAULT_COUNTRY,
  );
  if (!market) return null;
  const filter: QueryFilter = {
    source: INVOLVE_CAMPAIGN_SOURCE,
    country: market,
    ...activeWindowClause('dateEnd', now),
  };
  if (query.category?.trim()) filter.categoryKey = query.category.trim();
  // #503 — scope to one platform brand's deals (brand-detail "Explore more Deals").
  if (query.platformOfferId) {
    filter.offerId = new Types.ObjectId(query.platformOfferId);
  }
  return filter;
}

@Injectable()
export class ExploreService {
  constructor(private readonly store: InvolveXtraPort) {}

  /**
   * Fee Structure's `system` percent, the same fee payouts take. Missing or
   * unusable counts as 30% (members keep 70%).
   */
  async memberRateFeePercent(): Promise<number> {
    const feeSystem = await this.store.readSystemFeePercent();
    if (feeSystem === undefined) return DEFAULT_SYSTEM_FEE_PERCENT;
    return resolveMemberRateFeePercent(feeSystem);
  }

  async listShops(
    query: ExploreShopsQueryDto,
    now: Date = new Date(),
  ): Promise<Envelope<Record<string, unknown>>> {
    const feePercent = await this.memberRateFeePercent();
    const filter = buildXtraShopFilter(query, now, feePercent);

    // The stored fraction and the member rate rise together, so this sort
    // picks the right page. `_id` breaks ties. The page is then ordered by
    // the member rate itself (`orderXtraShopsByMemberRate`), and each row's
    // `cashbackRate` is that rate. The stored fraction is not written.
    const sort = buildXtraShopSort(query.sort);

    const page = await this.paginateShops(
      filter,
      sort,
      PUBLIC_SHOP_FIELDS,
      query.page,
      query.limit,
    );
    return {
      ...page,
      data: orderXtraShopsByMemberRate(page.data, query.sort, feePercent),
    };
  }

  /**
   * #2587 / #3130 — the GoGoLink coverage read for one exact Shopee TH shop
   * id: the same servable-row filter as `listShops`, plus whether the row has
   * a `trackingLink`. Internal only: the resolver checks the link's presence
   * and never copies it into a response; `POST /involve/xtra-click` loads it
   * and adds the member tag at click time.
   */
  async findShopCoverage(
    shopId: number,
    now: Date = new Date(),
  ): Promise<XtraShopCoverageRow | null> {
    const rows = (await this.store.findShops(
      buildXtraShopFilter({ shopId, country: DEFAULT_COUNTRY }, now),
      XTRA_SHOP_COVERAGE_FIELDS,
      { cashbackRate: -1, _id: 1 },
      undefined,
      1,
    )) as unknown as XtraShopCoverageRow[];
    return rows[0] ?? null;
  }

  /**
   * Saved shops: the public `/explore/shops` rows for the given Involve shop
   * ids, in the order given (the member's saved order). The same servable
   * filter as `listShops` applies, so a shop that is no longer live, or is
   * outside the country, is simply absent. The display fields only: never
   * `trackingLink` (PUBLIC_SHOP_FIELDS).
   */
  async listShopsByIds(
    shopIds: readonly number[],
    country: string | undefined,
    now: Date = new Date(),
  ): Promise<Record<string, unknown>[]> {
    if (shopIds.length === 0) return [];
    const feePercent = await this.memberRateFeePercent();
    const filter = buildXtraShopByIdsFilter(shopIds, country, now, feePercent);
    const rows = (await this.store.findShopsUnpaged(
      filter,
      PUBLIC_SHOP_FIELDS,
    )) as unknown as Record<string, unknown>[];
    const byShopId = new Map<unknown, Record<string, unknown>>();
    for (const row of rows) {
      if (!byShopId.has(row.shopId)) byShopId.set(row.shopId, row);
    }
    return shopIds.flatMap((shopId) => {
      const row = byShopId.get(shopId);
      return row ? [presentXtraShopRate(row, feePercent)] : [];
    });
  }

  async listDeals(
    query: ExploreDealsQueryDto,
    now: Date = new Date(),
  ): Promise<Envelope<Record<string, unknown>>> {
    // #1912 — campaigns are pulled per market into ONE collection, so the deal
    // surface must scope by market; otherwise a VN or PH voucher renders on the
    // TH surface. Every spelling resolves to one stored label: the app sends
    // "VN", Involve rows store "Vietnam".
    //
    // Unlike listShops this is an EXACT match, not a regex. A shop's country is
    // copied from the provider row, so its spelling is not ours to
    // canonicalise; `involve_campaigns.country` is written only by
    // `mapCampaignRow(row, market)` from XTRA_MARKET_COUNTRY, so the stored set
    // is closed and equality is both correct and the only predicate the
    // `{source:1, country:1, active:1}` index can serve — Mongo derives no
    // index bounds from a case-insensitive regex, which would have left that
    // index unable to do the job it was added for (#1919 review).
    //
    // A market outside that table (say SG) has no Xtra catalog at all, so it
    // gets an empty page rather than the default market's rows. `/explore/deals`
    // is public and unauthenticated — the query param is the ONLY market signal
    // — so a silent fallback here would leak Thai vouchers into a non-TH
    // session, the mirror image of the bug this scoping exists to fix.
    //
    // Rows written before the market dimension existed carry no `country` and
    // therefore match NO market. That is deliberate: their market is genuinely
    // unknown (the sync has pulled multiple markets since M2), and serving an
    // unknown-market voucher is the very bug being fixed. They are re-stamped
    // by the next campaigns sync that still finds them in the feed — the 4am
    // cron, but only on the stack where CRON_ENABLED is not 'false'; rows the
    // feed no longer returns are deactivated by the soft-delete sweep instead
    // (and that sweep is skipped entirely on a zero-row feed, so they may stay
    // unstamped indefinitely — still unservable either way). `POST
    // /admin/involve-xtra/sync-campaigns` (superadmin) forces a pass now.
    const filter = buildXtraDealFilter(query, now);
    if (!filter) {
      return emptyEnvelope(query.page, query.limit);
    }

    return this.paginateCampaigns(
      filter,
      { dateEnd: -1 },
      PUBLIC_CAMPAIGN_FIELDS,
      query.page,
      query.limit,
    );
  }

  private async paginateShops(
    filter: QueryFilter,
    sort: Record<string, 1 | -1>,
    projection: string,
    pageInput?: number,
    limitInput?: number,
  ): Promise<Envelope<Record<string, unknown>>> {
    const { page, limit } = resolvePaging(pageInput, limitInput);
    const [total, data] = await Promise.all([
      this.store.countShops(filter),
      this.store.findShops(filter, projection, sort, (page - 1) * limit, limit),
    ]);
    return {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      data,
    };
  }

  private async paginateCampaigns(
    filter: QueryFilter,
    sort: Record<string, 1 | -1>,
    projection: string,
    pageInput?: number,
    limitInput?: number,
  ): Promise<Envelope<Record<string, unknown>>> {
    const { page, limit } = resolvePaging(pageInput, limitInput);
    const [total, data] = await Promise.all([
      this.store.countCampaigns(filter),
      this.store.findCampaigns(
        filter,
        projection,
        sort,
        (page - 1) * limit,
        limit,
      ),
    ]);
    return {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      data,
    };
  }
}
