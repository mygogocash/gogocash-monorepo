import { Inject, Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { BrandReadPort } from 'src/brand/brand-read.port';
import { approvedConversionStatusMongoMatch } from 'src/common/conversion-status';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { plainRows } from './offer-plain-rows';
import {
  OfferPublicCmsReadPort,
  TOP_BRAND_CARD_FIELDS,
  type CuratedListRow,
  type LandingRailRow,
  type PublicCmsRow,
} from './offer-public-cms-read.port';
import { PostgresOfferPublicCmsReadAdapter } from './offer-public-cms-read.postgres.adapter';
import { ALL_BRAND_BANNER_MODEL, Banner } from './schemas/banner.schema';
import { LandingRailConfig } from './schemas/landing-rail-config.schema';
import { Offer } from './schemas/offer.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from './schemas/specific-page-banner.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';
import type { SpecificPageBannerTarget } from './specific-page-banner.contract';

const TOP_BRAND_CARD_SELECT = TOP_BRAND_CARD_FIELDS.join(' ');

/** One market's document, or the legacy one stored with no `market` at all. */
function marketFilter(
  market: string | null,
): { market: string } | { market: { $exists: false } } {
  return market === null ? { market: { $exists: false } } : { market };
}

/** A document is read as its plain object; a row that is one already stays. */
function asObject(row: unknown): unknown {
  const document = row as { toObject?: () => unknown };
  return document.toObject ? document.toObject() : row;
}

function documentRow<T extends PublicCmsRow>(document: unknown): T | null {
  return document ? (plainRows([asObject(document)])[0] as T) : null;
}

/**
 * `OfferPublicCmsReadPort` on MongoDB (#6463 Part 8). Each read is the one
 * `OfferService` sent before the move: the same filter, key for key and in
 * the same order, the same select, the same hydrated or lean read and the
 * same use of `.exec()`, and the ranking's four stages in the same order. A
 * store error is rethrown.
 *
 * The banner, curation, rail and card reads stay hydrated, as they were: a
 * document fills the schema's defaults in (a list the schema declares and the
 * row lacks reads as `[]`), and `toObject()` hands the row out. A lean read
 * would change what the service sees: a curation stored with only the legacy
 * `brands` list would fall back to it. The brand read stays lean.
 *
 * The page banner model stays optional, as it was on the service: without it
 * the page banner read answers `null` and sends nothing.
 */
@Injectable()
export class MongoOfferPublicCmsReadAdapter extends OfferPublicCmsReadPort {
  constructor(
    @InjectModel(Banner.name) private readonly bannerModel: Model<Banner>,
    @InjectModel(ALL_BRAND_BANNER_MODEL)
    private readonly allBrandBannerModel: Model<Banner>,
    @InjectModel(TopBrandConfig.name)
    private readonly topBrandConfigModel: Model<TopBrandConfig>,
    @InjectModel(LandingRailConfig.name)
    private readonly landingRailConfigModel: Model<LandingRailConfig>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @Inject(BrandReadPort)
    private readonly brandRead: Pick<BrandReadPort, 'findCardBrands'>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @Optional()
    @InjectModel(SPECIFIC_PAGE_BANNER_MODEL)
    private readonly specificPageBannerModel?: Model<Banner>,
  ) {
    super();
  }

  async findHomeBanner(market: string | null): Promise<PublicCmsRow | null> {
    return documentRow(
      await this.bannerModel.findOne(marketFilter(market)).exec(),
    );
  }

  async findPageBanner(
    target: SpecificPageBannerTarget,
    market: string | null,
  ): Promise<PublicCmsRow | null> {
    return documentRow(
      (await this.specificPageBannerModel
        ?.findOne({ target, ...marketFilter(market) })
        .exec()) ?? null,
    );
  }

  async findLegacyAllBrandsBanner(): Promise<PublicCmsRow | null> {
    return documentRow(await this.allBrandBannerModel.findOne().exec());
  }

  async findTopBrandConfig(
    market: string | null,
  ): Promise<CuratedListRow | null> {
    return documentRow<CuratedListRow>(
      await this.topBrandConfigModel
        .findOne(marketFilter(market) as never)
        .exec(),
    );
  }

  async findEnabledLandingRails(
    market: string | null,
  ): Promise<LandingRailRow[]> {
    const rails = await this.landingRailConfigModel
      .find({ enabled: { $ne: false }, ...marketFilter(market) })
      .exec();
    return plainRows(rails.map(asObject)) as LandingRailRow[];
  }

  async findLiveCardOffersByIds(
    ids: readonly string[],
  ): Promise<PublicCmsRow[]> {
    const offers = await this.offerModel
      .find({
        _id: { $in: [...ids] },
        ...ACTIVE_OFFER_FILTER,
      } as never)
      .select(TOP_BRAND_CARD_SELECT)
      .exec();
    return plainRows(offers.map(asObject));
  }

  async findLiveCardOffersByOfferIds(
    offerIds: readonly number[],
  ): Promise<PublicCmsRow[]> {
    const offers = await this.offerModel
      .find({
        offer_id: { $in: [...offerIds] },
        ...ACTIVE_OFFER_FILTER,
      } as never)
      .select(TOP_BRAND_CARD_SELECT)
      .exec();
    return plainRows(offers.map(asObject));
  }

  async findCardBrands(brandIds: readonly string[]): Promise<PublicCmsRow[]> {
    return this.brandRead.findCardBrands(brandIds);
  }

  async rankApprovedConversionOfferIds(
    since: Date,
    limit: number,
  ): Promise<unknown[]> {
    const ranked = await this.conversionModel.aggregate<{ _id: unknown }>([
      {
        $match: {
          // Every stored spelling of approved: legacy rows carry `paid`.
          conversion_status: approvedConversionStatusMongoMatch(),
          datetime_conversion: { $gte: since },
        },
      },
      { $group: { _id: '$offer_id', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: limit },
    ]);
    return plainRows(ranked).map((row) => row._id);
  }
}

/** The public CMS read port provider for OfferModule's providers. */
export const OFFER_PUBLIC_CMS_READ_PORT_PROVIDER: Provider = {
  provide: OfferPublicCmsReadPort,
  useFactory: (
    pool: Pool | null | undefined,
    bannerModel?: Model<Banner>,
    allBrandBannerModel?: Model<Banner>,
    topBrandConfigModel?: Model<TopBrandConfig>,
    landingRailConfigModel?: Model<LandingRailConfig>,
    offerModel?: Model<Offer>,
    brandRead?: Pick<BrandReadPort, 'findCardBrands'>,
    conversionModel?: Model<Conversion>,
    specificPageBannerModel?: Model<Banner>,
  ): OfferPublicCmsReadPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      if (
        !bannerModel ||
        !allBrandBannerModel ||
        !topBrandConfigModel ||
        !landingRailConfigModel ||
        !offerModel ||
        !brandRead ||
        !conversionModel
      ) {
        throw new Error(
          'Banner, curation, Offer, Conversion models and BrandReadPort are required when DATA_STORE is mongo.',
        );
      }
      return new MongoOfferPublicCmsReadAdapter(
        bannerModel,
        allBrandBannerModel,
        topBrandConfigModel,
        landingRailConfigModel,
        offerModel,
        brandRead,
        conversionModel,
        specificPageBannerModel,
      );
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresOfferPublicCmsReadAdapter(pool);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Banner.name), optional: true },
    { token: getModelToken(ALL_BRAND_BANNER_MODEL), optional: true },
    { token: getModelToken(TopBrandConfig.name), optional: true },
    { token: getModelToken(LandingRailConfig.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: BrandReadPort, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(SPECIFIC_PAGE_BANNER_MODEL), optional: true },
  ],
};
