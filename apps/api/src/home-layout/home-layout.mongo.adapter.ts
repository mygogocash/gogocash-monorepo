import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  HomeLayoutPort,
  type HomeLayoutRecord,
  type StoredHomeLayout,
} from './home-layout.port';
import {
  HomeLayoutEntry,
  type HomeLayoutDocument,
} from './schemas/home-layout.schema';

/**
 * `HomeLayoutPort` on MongoDB, the `market_home_layout` collection (#6395
 * Part 3). The queries are the ones `HomeLayoutService` ran itself before the
 * move.
 */
@Injectable()
export class MongoHomeLayoutAdapter extends HomeLayoutPort {
  constructor(
    @InjectModel(HomeLayoutEntry.name)
    private readonly entryModel: Model<HomeLayoutDocument>,
  ) {
    super();
  }

  async findByMarket(market: string): Promise<StoredHomeLayout | null> {
    return (await this.entryModel
      .findOne({ market })
      .lean()
      .exec()) as StoredHomeLayout | null;
  }

  async replace(layout: HomeLayoutRecord): Promise<void> {
    await this.entryModel.updateOne(
      { market: layout.market },
      {
        $set: {
          market: layout.market,
          modules: layout.modules,
          updated_at: layout.updated_at,
          updated_by: layout.updated_by,
        },
      },
      { upsert: true },
    );
  }
}

/** The layout's port, on MongoDB, for a module's providers. */
export const HOME_LAYOUT_PORT_PROVIDER: Provider = {
  provide: HomeLayoutPort,
  useClass: MongoHomeLayoutAdapter,
};
