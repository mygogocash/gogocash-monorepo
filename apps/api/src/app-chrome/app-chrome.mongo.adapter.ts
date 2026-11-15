import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import type { AppChromeFeatureBadge } from '@gogocash/contracts';

import {
  AppChromePort,
  type AppChromeCell,
  type StoredAppChromeCell,
} from './app-chrome.port';
import {
  AppChromeEntry,
  type AppChromeEntryDocument,
} from './schemas/app-chrome.schema';

/**
 * `AppChromePort` on MongoDB, the `market_app_chrome` collection (#6395
 * Part 3). The queries are the ones `AppChromeService` ran itself before the
 * move.
 */
@Injectable()
export class MongoAppChromeAdapter extends AppChromePort {
  constructor(
    @InjectModel(AppChromeEntry.name)
    private readonly entryModel: Model<AppChromeEntryDocument>,
  ) {
    super();
  }

  /** No sort: MongoDB's natural order, the order the cells were inserted. */
  async listCells(
    options: { maxTimeMS?: number } = {},
  ): Promise<StoredAppChromeCell[]> {
    const query = this.entryModel.find();
    const bounded =
      options.maxTimeMS === undefined
        ? query
        : query.maxTimeMS(options.maxTimeMS);
    return (await bounded.lean().exec()) as StoredAppChromeCell[];
  }

  /**
   * `$setOnInsert` rather than a find-then-create: two boots racing on an
   * empty collection converge on the same row, and a unique index collision
   * cannot overwrite a recorded opinion.
   */
  async insertCellIfAbsent(cell: AppChromeCell): Promise<void> {
    await this.entryModel.updateOne(
      { market: cell.market, slot: cell.slot },
      {
        $setOnInsert: {
          market: cell.market,
          slot: cell.slot,
          destination: cell.destination,
          updated_at: cell.updated_at,
          updated_by: cell.updated_by,
        },
      },
      { upsert: true },
    );
  }

  async upsertCell(
    cell: AppChromeCell & { badge: AppChromeFeatureBadge },
  ): Promise<void> {
    await this.entryModel.updateOne(
      { market: cell.market, slot: cell.slot },
      {
        $set: {
          market: cell.market,
          slot: cell.slot,
          destination: cell.destination,
          badge: cell.badge,
          updated_at: cell.updated_at,
          updated_by: cell.updated_by,
        },
      },
      { upsert: true },
    );
  }
}

/** The chrome's port, on MongoDB, for a module's providers. */
export const APP_CHROME_PORT_PROVIDER: Provider = {
  provide: AppChromePort,
  useClass: MongoAppChromeAdapter,
};
