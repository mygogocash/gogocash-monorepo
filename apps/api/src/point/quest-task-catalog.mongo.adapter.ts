import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import { Brand } from 'src/brand/schemas/brand.schema';
import { CASHBACK_ALLOWED_CLAUSE } from 'src/offer/cashback-allowed';
import { loadLinkedBrandNames } from 'src/offer/customer-offer-names';
import { Offer } from 'src/offer/schemas/offer.schema';

import { activeQuestFilter } from './quest-active-filter';
import {
  QuestTaskCatalogPort,
  type QuestCatalogOfferRow,
  type QuestCatalogRow,
  type QuestTaskOfferCountries,
} from './quest-task-catalog.port';
import { Quest } from './schemas/quest.schema';

// #3118: keeps in step with point.service.ts and SEED_OFFER_FILTER in
// quest-task-seed-from-offers.ts, which price the same set. A brand the
// partner forbids cashback on is not offered as a quest brand.
const ACTIVE_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
  ...CASHBACK_ALLOWED_CLAUSE,
};

// `banner`/`banner_mobile` are not rendered by the catalog — they are what
// `resolvePublicOfferLogo` needs to reject a banner duplicated into
// `logo_circle`. Drop them and a wide cover renders inside a circular tile.
// `merchant_id` is what scoring dedupes brand bonuses by, so the catalogue has
// to project it too — without it a merchant already priced by a stored task
// would render a second time as an offer fallback row.
// `brand_id` names the shop after its linked Brand (#2839, #2872). Only
// `publicOffer` leaves this module, and it never returns the link.
const CATALOG_OFFER_SELECT =
  '_id offer_name offer_name_display logo logo_circle logo_mobile logo_desktop banner banner_mobile disabled status extra_point merchant_id brand_id';

@Injectable()
export class MongoQuestTaskCatalogAdapter extends QuestTaskCatalogPort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @Optional()
    @InjectModel(Brand.name)
    private readonly brandModel?: Model<Brand>,
  ) {
    super();
  }

  async liveQuestById(
    id: Types.ObjectId,
    now: Date,
  ): Promise<QuestCatalogRow | null> {
    return await this.questModel
      .findOne({ ...activeQuestFilter(now), _id: id })
      .lean();
  }

  async questForAdmin(
    id: Types.ObjectId,
    { taskOfferCountries }: QuestTaskOfferCountries,
  ): Promise<QuestCatalogRow | null> {
    const questQuery = this.questModel.findById(id);
    if (taskOfferCountries) {
      questQuery.populate({
        path: 'tasks.offer',
        select: 'countries_iso countries',
      });
    }
    return await questQuery.lean();
  }

  async liveMonthlyQuest(now: Date): Promise<QuestCatalogRow | null> {
    return await this.questModel
      .findOne(activeQuestFilter(now, { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .lean();
  }

  async activeOffersByIds(
    ids: Types.ObjectId[],
  ): Promise<QuestCatalogOfferRow[]> {
    return await this.offerModel
      .find({ _id: { $in: ids }, ...ACTIVE_OFFER_FILTER } as any)
      .select(CATALOG_OFFER_SELECT)
      .lean();
  }

  async qualifyingLegacyOffers(limit: number): Promise<QuestCatalogOfferRow[]> {
    return await this.offerModel
      .find({ extra_point: { $gt: 1 }, ...ACTIVE_OFFER_FILTER } as any)
      .select(CATALOG_OFFER_SELECT)
      .sort({ extra_point: -1, offer_name: 1, _id: 1 })
      .limit(limit)
      .lean();
  }

  async linkedBrandNames(offers: QuestCatalogOfferRow[]) {
    return loadLinkedBrandNames(this.brandModel, offers);
  }
}

export const QUEST_TASK_CATALOG_PORT_PROVIDER: Provider = {
  provide: QuestTaskCatalogPort,
  useClass: MongoQuestTaskCatalogAdapter,
};
