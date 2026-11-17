import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';

import { countrySetInClause } from 'src/admin/scope/admin-geo-scope';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { countryEligibilityClause } from 'src/utils/country';
import { parseMarketListFilter } from 'src/utils/market';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { customerLiveOfferClauses } from './customer-live-offer-filter';
import {
  OfferBrowseReadPort,
  type OfferBrowsePage,
  type OfferBrowseQuery,
  type OfferBrowseRow,
} from './offer-browse-read.port';
import { offerCategoryClause } from './offer-category-filters';
import { MARKET_DEDUPE_SELECT } from './offer-market-dedupe';
import { plainRows } from './offer-plain-rows';
import {
  PUBLIC_OFFER_DETAIL_FIELDS,
  PUBLIC_OFFER_LIST_SELECT,
} from './public-offer-fields';
import { Offer } from './schemas/offer.schema';

// Selected for the tracking_period derivation only - never whitelisted into
// the response (pickPublicOfferDetail filters them back out).
const OFFER_DETAIL_DERIVATION_FIELDS = [
  'validation_terms',
  // Drives the confirm window in auto mode. Omitting it silently resolved
  // confirm_days to the 30-day default here while the admin preview showed the
  // partner value - the customer and the operator would read different promises.
  'payment_terms',
  'tracking_period_mode',
  'tracking_mode',
  'confirm_mode',
  'tracking_days',
  'confirm_days',
  'flow_type',
  'tracking_subtitle',
  'confirm_subtitle',
  // Fetched only to project competitor_rate_labels on detail. pickPublicOfferDetail
  // still strips the raw array.
  'competitor_rates',
] as const;
const PUBLIC_OFFER_DETAIL_SELECT = [
  ...PUBLIC_OFFER_DETAIL_FIELDS,
  ...OFFER_DETAIL_DERIVATION_FIELDS,
].join(' ');

/**
 * The filter `GET /offer` and `GET /offer/admin` send: what `OfferService.
 * findAll` built before the move (#6463 Part 10), key for key and in the same
 * order, from the query the service now hands the port.
 */
function browseFilter(query: OfferBrowseQuery): Record<string, unknown> {
  const admin = query.scope.kind === 'admin' ? query.scope : null;
  const filter: any = {};
  if (query.search) {
    const safeSearch = escapeRegexLiteral(query.search);
    const trimmedSearch = query.search.trim();
    const orConditions: Record<string, unknown>[] = [
      { offer_name: { $regex: safeSearch, $options: 'i' } },
      { offer_name_display: { $regex: safeSearch, $options: 'i' } },
      ...(admin
        ? [{ partner_display_name: { $regex: safeSearch, $options: 'i' } }]
        : []),
      { categories: { $regex: safeSearch, $options: 'i' } },
      { lookup_value: { $regex: safeSearch, $options: 'i' } },
      { countries: { $regex: safeSearch, $options: 'i' } },
    ];
    const numericOfferId = Number.parseInt(trimmedSearch, 10);
    if (trimmedSearch.length > 0 && String(numericOfferId) === trimmedSearch) {
      orConditions.push({ offer_id: numericOfferId });
    }
    if (Types.ObjectId.isValid(trimmedSearch) && trimmedSearch.length === 24) {
      orConditions.push({ _id: new Types.ObjectId(trimmedSearch) });
    }
    filter.$or = orConditions;
  }
  if (query.category) {
    // #438 - match partner feed `categories` OR an enabled admin brand-category
    // display override. Admin-assigned Electronics brands were invisible in
    // customer category browse when only the display tag was set.
    const categoryClause = offerCategoryClause(query.category);
    if (!Array.isArray(filter.$and)) {
      filter.$and = [];
    }
    filter.$and.push(categoryClause);
  }
  // #1891 - the country filter matches the dual-written `countries_iso`
  // tokens OR the legacy `countries` list. Both arms, never the indexed one
  // alone: reading the derived field by itself before the backfill lands
  // empties the catalogue rather than slowing it down. The app sends ISO-2
  // while Involve offers store full names, and both spellings canonicalise
  // through `toIso2Server`, folding in the International/Global markers so
  // those offers still match every market (#728). See
  // `countryEligibilityClause`.
  const countryClause = countryEligibilityClause(query.country);
  if (countryClause) {
    if (!Array.isArray(filter.$and)) {
      filter.$and = [];
    }
    filter.$and.push(countryClause);
  }
  if (!admin) {
    Object.assign(filter, customerLiveOfferClauses());
  } else {
    if (admin.status) {
      filter.status = admin.status;
    }
    if (admin.source) {
      filter.source = admin.source;
    }
    // #1890 - the shared admin market scope. An offer has no `market` of its
    // own; it belongs to a market by the countries it lists, so this reads the
    // indexed `countries_iso` multikey. The legacy `countries` regex OR arm is
    // gone as of the #1891 contract phase: the backfill reached 262/262 rows,
    // both shapes returned identical result sets on live data, and the arm was
    // what kept the query off the index entirely (`keysExamined: 0`).
    const scopeClause = countrySetInClause(admin.countrySet ?? 'all');
    if (scopeClause) {
      if (!Array.isArray(filter.$and)) {
        filter.$and = [];
      }
      filter.$and.push(scopeClause);
    }
    const marketFilter = parseMarketListFilter(admin.market);
    if (marketFilter) {
      if (!Array.isArray(filter.$and)) {
        filter.$and = [];
      }
      filter.$and.push({
        // `International`/`Global` offers are sold in every market and must
        // not vanish when one is selected (#728).
        countries_iso: {
          $in: [marketFilter, 'INTERNATIONAL', 'GLOBAL'],
        },
      });
    }
  }
  return filter;
}

/**
 * The page's filter: the query's, and the one-card-per-shop losers (#2839)
 * left out of the query rather than the page, so pagination and `total` agree.
 */
function listFilter(
  query: OfferBrowseQuery,
  excludeIds: readonly string[],
): Record<string, unknown> {
  const filter = browseFilter(query);
  return excludeIds.length
    ? { ...filter, _id: { $nin: [...excludeIds] } }
    : filter;
}

/** A document is read as its plain object; a row that is one already stays. */
function asObject(row: unknown): unknown {
  const document = row as { toObject?: () => unknown };
  return document.toObject ? document.toObject() : row;
}

/**
 * `OfferBrowseReadPort` on MongoDB (#6463 Part 10). The reads are the ones
 * `OfferService` sent before the move: the same filters, selects, sorts, skips
 * and limits, the same lean or hydrated read, and the same use of `.exec()`
 * (the page awaits `exec()`, the count awaits the query, the others await
 * `lean()`). A store error is rethrown.
 *
 * The page is a hydrated read, as it was: a document fills the schema's
 * defaults in, and `toObject()` hands the row out. The detail reads are lean.
 */
@Injectable()
export class MongoOfferBrowseReadAdapter extends OfferBrowseReadPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async findMarketDedupeCandidates(
    query: OfferBrowseQuery,
  ): Promise<OfferBrowseRow[]> {
    const rows = await this.offerModel
      .find(browseFilter(query) as never)
      .select(MARKET_DEDUPE_SELECT)
      .lean();
    return plainRows(rows) as OfferBrowseRow[];
  }

  async findPage(
    query: OfferBrowseQuery,
    page: OfferBrowsePage,
  ): Promise<OfferBrowseRow[]> {
    const admin = query.scope.kind === 'admin';
    let listQuery = this.offerModel.find(
      listFilter(query, page.excludeIds) as never,
    );
    if (!admin) {
      // Follow-up to #2842 - named fields only (`PUBLIC_OFFER_LIST_FIELDS`),
      // so a field added to the Offer schema later stays private by default.
      listQuery = listQuery.select(PUBLIC_OFFER_LIST_SELECT);
    }
    if (admin) {
      listQuery = listQuery.sort({
        datetime_created: -1,
        offer_name_display: 1,
        offer_name: 1,
      });
    } else {
      // #2841 - unique key, so pages are stable; keeps the "All" insertion order (#437).
      listQuery = listQuery.sort({ _id: 1 });
    }
    const documents = await listQuery.skip(page.skip).limit(page.limit).exec();
    return plainRows(documents.map(asObject)) as OfferBrowseRow[];
  }

  async countMatching(
    query: OfferBrowseQuery,
    excludeIds: readonly string[],
  ): Promise<number> {
    return await this.offerModel.countDocuments(
      listFilter(query, excludeIds) as never,
    );
  }

  async findLiveOfferIds(ids: readonly string[]): Promise<string[]> {
    const live = await this.offerModel
      .find({
        _id: { $in: [...ids] },
        ...ACTIVE_OFFER_FILTER,
      } as never)
      .select('_id')
      .lean();
    return live.map((row) => String(row._id));
  }

  async findPublicDetail(id: string): Promise<OfferBrowseRow | null> {
    const row = await this.offerModel
      .findOne({
        _id: id,
        ...ACTIVE_OFFER_FILTER,
        // #2156 - paste-URL / `source: 'manual'` rows cannot mint. Shop
        // detail must 404 them the same way the list already omits dead
        // Involve inventory, or a cached/deeplinked id keeps sending
        // members into a 100% failing activate.
        source: { $ne: 'manual' },
        // Wave A - refuse cards whose mint triple cannot resolve. A row can
        // pass every other gate and still burn /deeplink/generate when
        // offer_id / merchant_id are missing or non-positive.
        offer_id: { $type: 'number', $gt: 0 },
        merchant_id: { $type: 'number', $gt: 0 },
      } as never)
      .select(PUBLIC_OFFER_DETAIL_SELECT)
      .lean();
    return row ? (plainRows([row])[0] as OfferBrowseRow) : null;
  }

  async findAdminDetail(id: string): Promise<OfferBrowseRow | null> {
    const row = await this.offerModel.findById(id).lean();
    return row ? (plainRows([row])[0] as OfferBrowseRow) : null;
  }
}

/** The browse read port, on MongoDB, for OfferModule's providers. */
export const OFFER_BROWSE_READ_PORT_PROVIDER: Provider = {
  provide: OfferBrowseReadPort,
  useClass: MongoOfferBrowseReadAdapter,
};
