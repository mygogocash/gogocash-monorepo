import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';

import {
  ALL_BRAND_BANNER_MODEL,
  Banner,
} from 'src/offer/schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';

import {
  AdminBannersPort,
  type BannerFields,
  type BannerRow,
  type HomeBannerSlot,
  type PageBannerSlot,
} from './admin-banners.port';

type StoredRow = Record<string, unknown>;

/**
 * A read banner as the port answers it: the document's `toObject()`, which
 * is the value the service read before the move (the banner schemas have no
 * nested path, getter, transform or Map, and hydration adds the defaults of
 * the links and kinds a stored row lacks, as before), with an ObjectId id as
 * its text in its place, in a new object. A model stand-in that answers a
 * plain object is answered as a copy of it.
 */
function bannerRow(document: unknown): BannerRow | null {
  if (!document) return null;
  const plain =
    typeof (document as { toObject?: unknown }).toObject === 'function'
      ? (document as { toObject(): StoredRow }).toObject()
      : (document as StoredRow);
  const id = (document as { _id?: unknown })._id;
  return {
    ...plain,
    _id: id instanceof Types.ObjectId ? id.toHexString() : id,
  } as BannerRow;
}

/** The filter the service sent for a home banner slot. */
function homeFilter(slot: HomeBannerSlot): StoredRow {
  switch (slot.by) {
    case 'market':
      return { market: slot.market };
    case 'untagged':
      return { market: { $exists: false } };
    case 'id':
      return { _id: slot.id };
  }
}

/** The filter the service sent for a page banner slot. */
function pageFilter(slot: PageBannerSlot): StoredRow {
  switch (slot.by) {
    case 'market':
      return { target: slot.target, market: slot.market };
    case 'untagged':
      return { target: slot.target, market: { $exists: false } };
    case 'id':
      return { _id: slot.id };
  }
}

/**
 * `AdminBannersPort` on MongoDB (#6402 Part 27): the `banners`,
 * `specific_page_banners` and `all_brand_banners` collections, and the only
 * part of the admin banner routes that injects their models. Each method
 * sends the call `AdminService` sent before the move, call for call:
 * - a read is `findOne(filter)` (the legacy read `findOne()`, with no
 *   argument), hydrated, run by `.exec()`;
 * - a write is `findOneAndUpdate(filter, { $set: fields }, { upsert: true,
 *   returnDocument: 'after' })`, run by `.exec()`; its answer was never read.
 *
 * The filters are the service's, key for key: `{ market }`, `{ market: {
 * $exists: false } }` and `{ _id }`; for a page, `{ target, market }`,
 * `{ target, market: { $exists: false } }` and `{ _id }`. An id slot hands
 * Mongoose the id's text, which it casts to the ObjectId the service used to
 * send. Nothing here catches: a store error, a duplicate key included,
 * reaches the service as the model threw it. Each method is `async`, so a
 * query that cannot even be built rejects, as it did inside the service's
 * own `async` methods.
 */
@Injectable()
export class MongoAdminBannersAdapter extends AdminBannersPort {
  constructor(
    @InjectModel(Banner.name) private readonly homeModel: Model<Banner>,
    @InjectModel(SPECIFIC_PAGE_BANNER_MODEL)
    private readonly pageModel: Model<Banner>,
    @InjectModel(ALL_BRAND_BANNER_MODEL)
    private readonly legacyModel: Model<Banner>,
  ) {
    super();
  }

  async homeBanner(slot: HomeBannerSlot): Promise<BannerRow | null> {
    return bannerRow(await this.homeModel.findOne(homeFilter(slot)).exec());
  }

  async writeHomeBanner(
    slot: HomeBannerSlot,
    fields: BannerFields,
  ): Promise<void> {
    await this.homeModel
      .findOneAndUpdate(
        homeFilter(slot),
        { $set: fields },
        { upsert: true, returnDocument: 'after' },
      )
      .exec();
  }

  async pageBanner(slot: PageBannerSlot): Promise<BannerRow | null> {
    return bannerRow(await this.pageModel.findOne(pageFilter(slot)).exec());
  }

  async writePageBanner(
    slot: PageBannerSlot,
    fields: BannerFields,
  ): Promise<void> {
    await this.pageModel
      .findOneAndUpdate(
        pageFilter(slot),
        { $set: fields },
        { upsert: true, returnDocument: 'after' },
      )
      .exec();
  }

  async legacyAllBrandBanner(): Promise<BannerRow | null> {
    return bannerRow(await this.legacyModel.findOne().exec());
  }
}

export const ADMIN_BANNERS_PORT_PROVIDER: Provider = {
  provide: AdminBannersPort,
  useClass: MongoAdminBannersAdapter,
};
