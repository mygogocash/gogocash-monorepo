import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  AppOpenPopupPort,
  type AppOpenPopupRow,
  type StoredAppOpenPopupSet,
} from './app-open-popup.port';
import {
  APP_OPEN_POPUP_SET_KEY,
  AppOpenPopupSet,
} from './schemas/app-open-popup.schema';

/**
 * `AppOpenPopupPort` on MongoDB, the `app_open_popup_sets` collection (#6395
 * Part 4). The queries are the ones `AppOpenPopupService` ran itself before
 * the move. The legacy TH singleton is the document keyed
 * `APP_OPEN_POPUP_SET_KEY` with no market.
 */
@Injectable()
export class MongoAppOpenPopupAdapter extends AppOpenPopupPort {
  constructor(
    @InjectModel(AppOpenPopupSet.name)
    private readonly setModel: Model<AppOpenPopupSet>,
  ) {
    super();
  }

  async findMarketSet(market: string): Promise<StoredAppOpenPopupSet | null> {
    return (await this.setModel
      .findOne({ market })
      .lean()
      .exec()) as StoredAppOpenPopupSet | null;
  }

  async findThSet(): Promise<StoredAppOpenPopupSet | null> {
    const namedTh = await this.setModel.findOne({ market: 'TH' }).lean().exec();
    if (namedTh) {
      return namedTh as StoredAppOpenPopupSet;
    }
    return (await this.setModel
      .findOne({ key: APP_OPEN_POPUP_SET_KEY })
      .lean()
      .exec()) as StoredAppOpenPopupSet | null;
  }

  async replaceMarketSet(
    market: string,
    popups: AppOpenPopupRow[],
  ): Promise<StoredAppOpenPopupSet | null> {
    return (await this.setModel
      .findOneAndUpdate(
        { key: market, market },
        { $set: { key: market, market, popups } },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec()) as StoredAppOpenPopupSet | null;
  }

  async replaceThSet(
    popups: AppOpenPopupRow[],
  ): Promise<StoredAppOpenPopupSet | null> {
    const namedTh = await this.setModel.findOne({ market: 'TH' }).lean().exec();
    if (namedTh) {
      return (await this.setModel
        .findOneAndUpdate(
          { _id: (namedTh as { _id: unknown })._id },
          { $set: { popups } },
          { returnDocument: 'after' },
        )
        .lean()
        .exec()) as StoredAppOpenPopupSet | null;
    }
    return (await this.setModel
      .findOneAndUpdate(
        { key: APP_OPEN_POPUP_SET_KEY },
        { $set: { popups } },
        {
          upsert: true,
          returnDocument: 'after',
          setDefaultsOnInsert: true,
        },
      )
      .lean()
      .exec()) as StoredAppOpenPopupSet | null;
  }
}

/** The popup's port, on MongoDB, for a module's providers. */
export const APP_OPEN_POPUP_PORT_PROVIDER: Provider = {
  provide: AppOpenPopupPort,
  useClass: MongoAppOpenPopupAdapter,
};
