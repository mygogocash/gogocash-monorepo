import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { FeaturedSearchTerm } from 'src/admin/search/schemas/featured-term.schema';
import { SearchBlacklist } from 'src/admin/search/schemas/blacklist.schema';
import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { Brand } from 'src/brand/schemas/brand.schema';

import { MARKET_DEDUPE_BRAND_SELECT } from './offer-market-dedupe';
import { plainRows } from './offer-plain-rows';
import {
  OfferSearchCatalogueReadPort,
  type FeaturedSearchTermRow,
  type MarketDedupeBrandRow,
  type SearchBlacklistRow,
  type SearchBoostRuleRow,
  type SearchRankingRules,
} from './offer-search-catalogue-read.port';

/**
 * `OfferSearchCatalogueReadPort` on MongoDB (#6463). Each read is the one
 * `OfferService` sent before the move: the same model, filter, select, sort
 * and `lean` read, and no `.exec()` (the service awaited the query). A store
 * error is rethrown.
 *
 * The three search collections belong to the admin search module (#6402) and
 * Brand to #6464; this adapter is the offer module's named exception for
 * them.
 */
@Injectable()
export class MongoOfferSearchCatalogueReadAdapter extends OfferSearchCatalogueReadPort {
  constructor(
    @InjectModel(SearchBlacklist.name)
    private readonly searchBlacklistModel: Model<SearchBlacklist>,
    @InjectModel(SearchBoostRule.name)
    private readonly searchBoostModel: Model<SearchBoostRule>,
    @InjectModel(FeaturedSearchTerm.name)
    private readonly featuredSearchModel: Model<FeaturedSearchTerm>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
  ) {
    super();
  }

  /**
   * The three reads are started in this order inside one `Promise.all`, as the
   * ranking started them: a store that throws on the first read in the call
   * itself (not through the returned query) never starts the other two.
   */
  async findSearchRankingRules(): Promise<SearchRankingRules> {
    const [blacklist, boosts, featured] = await Promise.all([
      this.searchBlacklistModel.find().lean(),
      this.searchBoostModel.find({ is_active: { $ne: false } }).lean(),
      this.featuredSearchModel
        .find({ is_active: { $ne: false } })
        .sort({ sort_order: 1 })
        .lean(),
    ]);
    return {
      blacklist: plainRows(blacklist) as SearchBlacklistRow[],
      boosts: plainRows(boosts) as SearchBoostRuleRow[],
      featured: plainRows(featured) as FeaturedSearchTermRow[],
    };
  }

  async findActiveFeaturedTerms(): Promise<FeaturedSearchTermRow[]> {
    const rows = await this.featuredSearchModel
      .find({ is_active: { $ne: false } })
      .sort({ sort_order: 1 })
      .lean();
    return plainRows(rows) as FeaturedSearchTermRow[];
  }

  async findMarketDedupeBrands(
    brandIds: readonly string[],
  ): Promise<MarketDedupeBrandRow[]> {
    const rows = await this.brandModel
      .find({ _id: { $in: [...brandIds] }, disabled: { $ne: true } } as never)
      .select(MARKET_DEDUPE_BRAND_SELECT)
      .lean();
    return plainRows(rows) as MarketDedupeBrandRow[];
  }
}

/** The search-catalogue read port, on MongoDB, for OfferModule's providers. */
export const OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER: Provider = {
  provide: OfferSearchCatalogueReadPort,
  useClass: MongoOfferSearchCatalogueReadAdapter,
};
