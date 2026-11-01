import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { countryExactMatchRegex } from 'src/utils/country';
import {
  resolveMemberRateFeePercent,
  xtraMemberCashbackRate,
  xtraPartnerCashbackFloor,
} from 'src/offer/member-rate-rule';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

// mongoose 9 does not root-export FilterQuery; the codebase types query filters
// as plain objects. Keep that idiom + cast at the model call sites.
type QueryFilter = Record<string, unknown>;

import {
  INVOLVE_CAMPAIGN_SOURCE,
  InvolveCampaign,
} from './schemas/involve-campaign.schema';
import {
  INVOLVE_SHOP_MARKETPLACE,
  INVOLVE_SHOP_SOURCE,
  InvolveShop,
} from './schemas/involve-shop.schema';
import { resolveXtraMarketCountry } from './involve-xtra.markets';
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
const PUBLIC_SHOP_FIELDS =
  'shopId shopName shopType shopLink shopImage shopBanner cashbackRate ' +
  'categoryKey country periodEnd offerId parentOfferName';
// #3130 — no `trackingLink` here either: a deal opens through its parent
// offer's shop page, never the raw partner link.
const PUBLIC_CAMPAIGN_FIELDS =
  'campaignBannerId offerName campaignName description voucherCode ' +
  'bannerImageUrl categoryKey withBanner dateEnd offerId country';
// Internal only (GoGoLink coverage, #2587 / #3130): a shop row is coverage only
// when it has a link to open, so this read checks that `trackingLink` exists.
// Never return a row read with this projection to a client.
const XTRA_SHOP_COVERAGE_FIELDS =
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

@Injectable()
export class ExploreService {
  constructor(
    @InjectModel(InvolveShop.name)
    private readonly shopModel: Model<InvolveShop>,
    @InjectModel(InvolveCampaign.name)
    private readonly campaignModel: Model<InvolveCampaign>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRate>,
  ) {}

  /** Fee Structure `system` percent (30% fallback), for the OPEN-4 after-fee cut. */
  private async systemFeePercent(): Promise<number> {
    const fee = (await this.feeRateModel
      .findOne()
      .select('system')
      .lean()
      .exec()) as { system?: unknown } | null;
    return resolveMemberRateFeePercent(fee?.system);
  }

  /**
   * #3129 item 4 / OPEN-4: public Xtra rows carry the after-fee rate members
   * see. Stored Mongo `cashbackRate` stays the partner fraction (payouts
   * unchanged); only the response is cut.
   */
  private withMemberCashbackRates(
    rows: Record<string, unknown>[],
    feePercent: number,
  ): Record<string, unknown>[] {
    return rows.map((row) => {
      const rate = row.cashbackRate;
      if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
        return row;
      }
      return {
        ...row,
        cashbackRate: xtraMemberCashbackRate(rate, feePercent),
      };
    });
  }

  async listShops(
    query: ExploreShopsQueryDto,
    now: Date = new Date(),
  ): Promise<Envelope<Record<string, unknown>>> {
    const feePercent = await this.systemFeePercent();
    const filter = this.shopFilter(query, now, feePercent);

    // _id breaks ties (many shops share a rate) so skip/limit pages never
    // repeat or skip a shop as the shop page reads them one by one.
    // Sort order of after-fee rates matches stored partner rates (monotonic).
    const sort =
      query.sort === 'latest'
        ? ({ syncedAt: -1, _id: 1 } as const)
        : query.sort === 'lowest_cashback'
          ? ({ cashbackRate: 1, _id: 1 } as const)
          : ({ cashbackRate: -1, _id: 1 } as const);

    const page = await this.paginate(
      this.shopModel,
      filter,
      sort,
      PUBLIC_SHOP_FIELDS,
      query.page,
      query.limit,
    );
    return {
      ...page,
      data: this.withMemberCashbackRates(page.data, feePercent),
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
    // Coverage is internal: return the stored partner rate. GoLink applies the
    // OPEN-4 after-fee cut when it builds the member-facing commission_store.
    const feePercent = await this.systemFeePercent();
    const rows = (await this.shopModel
      .find(
        this.shopFilter(
          { shopId, country: DEFAULT_COUNTRY },
          now,
          feePercent,
        ) as never,
      )
      .select(XTRA_SHOP_COVERAGE_FIELDS)
      .sort({ cashbackRate: -1, _id: 1 })
      .limit(1)
      .lean()
      .exec()) as unknown as XtraShopCoverageRow[];
    return rows[0] ?? null;
  }

  /** The servable-shop filter shared by `listShops` and `listShopsByIds`. */
  private shopFilter(
    query: ExploreShopsQueryDto,
    now: Date,
    feePercent: number,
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
      // #3129 item 4: cashbackMin is the after-fee rate; raise the stored
      // partner floor so the filter matches what members see.
      filter.cashbackRate = {
        $gte: xtraPartnerCashbackFloor(query.cashbackMin, feePercent),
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
    const feePercent = await this.systemFeePercent();
    const filter: QueryFilter = {
      ...this.shopFilter({ country }, now, feePercent),
      shopId: { $in: [...shopIds] },
    };
    const rows = (await this.shopModel
      .find(filter as never)
      .select(PUBLIC_SHOP_FIELDS)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    const byShopId = new Map<unknown, Record<string, unknown>>();
    for (const row of this.withMemberCashbackRates(rows, feePercent)) {
      if (!byShopId.has(row.shopId)) byShopId.set(row.shopId, row);
    }
    return shopIds.flatMap((shopId) => {
      const row = byShopId.get(shopId);
      return row ? [row] : [];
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
    const market = resolveXtraMarketCountry(
      query.country?.trim() || DEFAULT_COUNTRY,
    );
    if (!market) {
      return emptyEnvelope(query.page, query.limit);
    }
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

    return this.paginate(
      this.campaignModel,
      filter,
      { dateEnd: -1 } as const,
      PUBLIC_CAMPAIGN_FIELDS,
      query.page,
      query.limit,
    );
  }

  private async paginate<T>(
    model: Model<T>,
    filter: QueryFilter,
    sort: Record<string, 1 | -1>,
    projection: string,
    pageInput?: number,
    limitInput?: number,
  ): Promise<Envelope<Record<string, unknown>>> {
    const { page, limit } = resolvePaging(pageInput, limitInput);
    const [total, data] = await Promise.all([
      model.countDocuments(filter as never),
      model
        .find(filter as never)
        .select(projection)
        .sort(sort)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
    ]);
    return {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      data: data as Record<string, unknown>[],
    };
  }
}
