import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Offer } from './schemas/offer.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';
import type { TopBrandConfigLike } from './top-brand.contract';
import {
  TopBrandMembershipPort,
  type TopBrandWrittenLists,
} from './top-brand-membership.port';

/** An id the offer collection can hold: invalid and blank ids are dropped. */
function toObjectIds(ids: readonly string[]): Types.ObjectId[] {
  return ids
    .map((id) => String(id ?? '').trim())
    .filter((id) => Types.ObjectId.isValid(id))
    .map((id) => new Types.ObjectId(id));
}

/**
 * `TopBrandMembershipPort` on MongoDB: the `topbrandconfigs` and `offers`
 * collections (#6463 Part 6). The commands are the ones `top-brand-membership.ts`
 * sent before the move: `findOne().lean().exec()` for the read, an `updateOne`
 * on `{}` for the pull and for the upsert, and up to two `updateMany` calls on
 * `Offer`. The writes are awaited as they were, and a store error is rethrown
 * untouched, so `AdminService` still sees the error it saw.
 */
@Injectable()
export class MongoTopBrandMembershipAdapter extends TopBrandMembershipPort {
  constructor(
    @InjectModel(TopBrandConfig.name)
    private readonly topBrandConfigModel: Model<TopBrandConfig>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async findLists(): Promise<TopBrandConfigLike | null> {
    const config = await this.topBrandConfigModel.findOne().lean().exec();
    if (!config) return null;
    // Only the three lists, and only the ones the document holds: an absent
    // device list means "use brands", an empty one means "cleared".
    const lists: TopBrandConfigLike = {};
    if (config.brands !== undefined) lists.brands = config.brands;
    if (config.brandsDesktop !== undefined) {
      lists.brandsDesktop = config.brandsDesktop;
    }
    if (config.brandsMobile !== undefined) {
      lists.brandsMobile = config.brandsMobile;
    }
    return lists;
  }

  async removeOffer(offerId: string): Promise<void> {
    await this.topBrandConfigModel.updateOne(
      {},
      {
        $pull: {
          brands: { offerId },
          brandsDesktop: { offerId },
          brandsMobile: { offerId },
        },
      },
    );
  }

  async replaceLists(lists: TopBrandWrittenLists): Promise<void> {
    await this.topBrandConfigModel.updateOne(
      {},
      {
        $set: {
          brands: lists.brands,
          brandsDesktop: lists.brandsDesktop,
          brandsMobile: lists.brandsMobile,
        },
      },
      { upsert: true },
    );
  }

  async setExtraStoreMembers(offerIds: readonly string[]): Promise<void> {
    const objectIds = toObjectIds(offerIds);

    if (objectIds.length === 0) {
      await this.offerModel
        .updateMany({ extra_store: true }, { $set: { extra_store: false } })
        .exec();
      return;
    }

    await this.offerModel
      .updateMany({ _id: { $in: objectIds } }, { $set: { extra_store: true } })
      .exec();
    await this.offerModel
      .updateMany(
        { extra_store: true, _id: { $nin: objectIds } },
        { $set: { extra_store: false } },
      )
      .exec();
  }
}

/** The top-brand membership port, on MongoDB, for the offer module's providers. */
export const TOP_BRAND_MEMBERSHIP_PORT_PROVIDER: Provider = {
  provide: TopBrandMembershipPort,
  useClass: MongoTopBrandMembershipAdapter,
};
