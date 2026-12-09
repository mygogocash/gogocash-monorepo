import { Inject, Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { FeaturedSearchTerm } from 'src/admin/search/schemas/featured-term.schema';
import { SearchBlacklist } from 'src/admin/search/schemas/blacklist.schema';
import { SearchBoostRule } from 'src/admin/search/schemas/boost-rule.schema';
import { BrandReadPort } from 'src/brand/brand-read.port';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { plainRows } from './offer-plain-rows';
import {
  OfferSearchCatalogueReadPort,
  type FeaturedSearchTermRow,
  type MarketDedupeBrandRow,
  type SearchBlacklistRow,
  type SearchBoostRuleRow,
  type SearchRankingRules,
} from './offer-search-catalogue-read.port';
import { PostgresOfferSearchCatalogueReadAdapter } from './offer-search-catalogue-read.postgres.adapter';

/**
 * `OfferSearchCatalogueReadPort` on MongoDB (#6463). Each read is the one
 * `OfferService` sent before the move: the same model, filter, select, sort
 * and `lean` read, and no `.exec()` (the service awaited the query). A store
 * error is rethrown.
 *
 * The three search collections belong to admin search (#6402). Brand reads
 * delegate to BrandReadPort (#6464 Part 21).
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
    @Inject(BrandReadPort)
    private readonly brandRead: Pick<BrandReadPort, 'findMarketDedupeBrands'>,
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
    return (await this.brandRead.findMarketDedupeBrands(
      brandIds,
    )) as MarketDedupeBrandRow[];
  }
}

/** The search-catalogue read port provider for OfferModule's providers. */
export const OFFER_SEARCH_CATALOGUE_READ_PORT_PROVIDER: Provider = {
  provide: OfferSearchCatalogueReadPort,
  useFactory: (
    pool: Pool | null | undefined,
    searchBlacklistModel?: Model<SearchBlacklist>,
    searchBoostModel?: Model<SearchBoostRule>,
    featuredSearchModel?: Model<FeaturedSearchTerm>,
    brandRead?: Pick<BrandReadPort, 'findMarketDedupeBrands'>,
  ): OfferSearchCatalogueReadPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      if (
        !searchBlacklistModel ||
        !searchBoostModel ||
        !featuredSearchModel ||
        !brandRead
      ) {
        throw new Error(
          'Search models and BrandReadPort are required when DATA_STORE is mongo.',
        );
      }
      return new MongoOfferSearchCatalogueReadAdapter(
        searchBlacklistModel,
        searchBoostModel,
        featuredSearchModel,
        brandRead,
      );
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresOfferSearchCatalogueReadAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(SearchBlacklist.name), optional: true },
    { token: getModelToken(SearchBoostRule.name), optional: true },
    { token: getModelToken(FeaturedSearchTerm.name), optional: true },
    { token: BrandReadPort, optional: true },
  ],
};
