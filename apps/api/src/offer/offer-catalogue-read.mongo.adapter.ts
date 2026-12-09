import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from 'src/admin/summary/admin-v2-summary';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { activeQuestFilter } from 'src/point/quest-active-filter';
import { Quest } from 'src/point/schemas/quest.schema';
import { countryEligibilityClause } from 'src/utils/country';

import { ACTIVE_OFFER_FILTER } from './active-offer-filter';
import { customerLiveOfferClauses } from './customer-live-offer-filter';
import {
  liveBrandsInCategoryFilter,
  termsBrandsOfCategoryFilter,
} from './offer-category-filters';
import {
  OfferCatalogueReadPort,
  type MemberLinkRow,
  type MemberLinksPage,
  type OfferCatalogueRow,
  type OfferCategoryRef,
} from './offer-catalogue-read.port';
import { PostgresOfferCatalogueReadAdapter } from './offer-catalogue-read.postgres.adapter';
import { plainRows } from './offer-plain-rows';
import {
  PUBLIC_OFFER_EXTRA_POINT_SELECT,
  PUBLIC_OFFER_LIST_SELECT,
} from './public-offer-fields';
import { Offer } from './schemas/offer.schema';

/**
 * `OfferCatalogueReadPort` on MongoDB (#6463 Part 9, Part 11 for the names of
 * a member's links, and Part 18 for the extra-point list's quest and the
 * member's links). The reads are the ones `OfferService` sent before the
 * move: the same filters, selects, sorts, skips, limits, time bounds and
 * `lean` reads, and the same use of `.exec()` (the counts call it, the lists
 * await the query). A store error is rethrown.
 */
@Injectable()
export class MongoOfferCatalogueReadAdapter extends OfferCatalogueReadPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    // #6403: the GoGoQuest whose tasks the extra-point list shows.
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    // #6398: the member's links on `POST /offer/my-offers`.
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
  ) {
    super();
  }

  async findExtraStoreOffers(): Promise<OfferCatalogueRow[]> {
    // The customer catalogue rule, the same one `findAll` applies, so the
    // cashback guard (#2874) cannot be missed here.
    const filter: Record<string, unknown> = customerLiveOfferClauses();
    filter.extra_store = true;
    const rows = await this.offerModel
      .find(filter as never)
      .select(PUBLIC_OFFER_LIST_SELECT)
      .sort({ extra_store_sort: 1 })
      .lean();
    return plainRows(rows);
  }

  async findClaimBrandOffers(
    country: string | undefined,
  ): Promise<OfferCatalogueRow[]> {
    const filter: Record<string, unknown> = {};
    // Same country clause as browse (#1891) - the claim dropdown is the
    // reachable set, so the two paths cannot drift apart.
    const countryClause = countryEligibilityClause(country);
    if (countryClause) {
      filter.$and = [countryClause];
    }
    const rows = await this.offerModel
      .find(filter as never)
      .select('offer_name_display offer_name disabled status brand_id')
      .sort({ offer_name_display: 1, offer_name: 1 })
      .lean();
    return plainRows(rows);
  }

  async findLiveOffersByIds(
    ids: readonly string[],
  ): Promise<OfferCatalogueRow[]> {
    const rows = await this.offerModel
      .find({
        _id: { $in: ids.map((id) => new Types.ObjectId(id)) },
        ...ACTIVE_OFFER_FILTER,
      } as never)
      .select(PUBLIC_OFFER_LIST_SELECT)
      .lean();
    return plainRows(rows);
  }

  async findLegacyExtraPointOffers(): Promise<OfferCatalogueRow[]> {
    const rows = await this.offerModel
      .find({ extra_point: { $gt: 1 }, ...ACTIVE_OFFER_FILTER } as never)
      .select(PUBLIC_OFFER_EXTRA_POINT_SELECT)
      .sort({ extra_point: -1, offer_name: 1 })
      .lean();
    return plainRows(rows);
  }

  countLiveBrandsInCategory(categoryName: string): Promise<number> {
    return this.offerModel
      .countDocuments(liveBrandsInCategoryFilter(categoryName) as never)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }

  countTermsBrandsOfCategory(category: OfferCategoryRef): Promise<number> {
    return this.offerModel
      .countDocuments(termsBrandsOfCategoryFilter(category) as never)
      .maxTimeMS(ADMIN_V2_SUMMARY_MAX_TIME_MS)
      .exec();
  }

  async findNamesByProviderOfferIds(
    offerIds: readonly number[],
  ): Promise<OfferCatalogueRow[]> {
    // The member's links read (#6463 Part 11): every offer with one of these
    // provider ids, live or not, and three fields of each.
    const rows = await this.offerModel
      .find({ offer_id: { $in: [...offerIds] } } as never)
      .select('offer_id offer_name source')
      .lean();
    return plainRows(rows);
  }

  async findCurrentGgqQuest(now: Date): Promise<OfferCatalogueRow | null> {
    // The read `getOfferExtraPoint` sent (#6463 Part 18): the newest live
    // GoGoQuest, by start and then by `_id`.
    const quest = await this.questModel
      .findOne(activeQuestFilter(now, { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .lean();
    return quest === null ? null : plainRows([quest])[0];
  }

  async findMemberLinks(
    memberId: string,
    page: MemberLinksPage,
  ): Promise<MemberLinkRow[]> {
    // The read `findMyOffer` sent (#6463 Part 18): the member's links, newest
    // first, one page.
    const rows = await this.deeplinkModel
      .find({ user_id: new Types.ObjectId(memberId) })
      .sort({ _id: -1 })
      .skip(page.skip)
      .limit(page.limit)
      .lean();
    return plainRows(rows) as MemberLinkRow[];
  }
}

/** The catalogue read port for OfferModule's providers. */
export const OFFER_CATALOGUE_READ_PORT_PROVIDER: Provider = {
  provide: OfferCatalogueReadPort,
  useFactory: (
    pool: Pool | null | undefined,
    offerModel?: Model<Offer>,
    questModel?: Model<Quest>,
    deeplinkModel?: Model<Deeplink>,
  ): OfferCatalogueReadPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresOfferCatalogueReadAdapter(pool);
    }
    if (!offerModel || !questModel || !deeplinkModel) {
      throw new Error(
        'OfferCatalogueReadPort requires Offer, Quest, and Deeplink models on MongoDB.',
      );
    }
    return new MongoOfferCatalogueReadAdapter(
      offerModel,
      questModel,
      deeplinkModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(Deeplink.name), optional: true },
  ],
};
