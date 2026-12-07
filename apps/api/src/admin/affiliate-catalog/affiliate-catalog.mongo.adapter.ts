import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  AffiliateCatalogPort,
  type CatalogueCoverageRow,
} from './affiliate-catalog.port';
import { PostgresAffiliateCatalogAdapter } from './affiliate-catalog.postgres.adapter';

type CoverageAggRow = {
  _id: unknown;
  total: number;
  approved: number;
  pending_review: number;
  rejected: number;
  last_synced_at?: Date | string | null;
};

/**
 * #6402 Part 41: the MongoDB side of `AffiliateCatalogPort`, and the only file
 * of `admin/affiliate-catalog` that injects a model. The coverage read is the
 * aggregation `AffiliateCatalogAdminService` sent before the move, stage for
 * stage and awaited the same way (no `.exec()`, no options). Each group's
 * `_id` leaves as `source`, through `plainRows`.
 */
@Injectable()
export class MongoAffiliateCatalogAdapter extends AffiliateCatalogPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
  ) {
    super();
  }

  async coverageBySource(): Promise<CatalogueCoverageRow[]> {
    const grouped = (await this.offerModel.aggregate<CoverageAggRow>([
      {
        $group: {
          _id: {
            $cond: [
              {
                $or: [
                  { $eq: [{ $ifNull: ['$source', null] }, null] },
                  { $eq: ['$source', ''] },
                ],
              },
              'involve',
              '$source',
            ],
          },
          total: { $sum: 1 },
          approved: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$status', 'pending_review'] },
                    { $ne: ['$status', 'rejected'] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          pending_review: {
            $sum: {
              $cond: [{ $eq: ['$status', 'pending_review'] }, 1, 0],
            },
          },
          rejected: {
            $sum: {
              $cond: [{ $eq: ['$status', 'rejected'] }, 1, 0],
            },
          },
          last_synced_at: { $max: '$partner_last_synced_at' },
        },
      },
    ])) as CoverageAggRow[];

    return plainRows(grouped).map(
      ({ _id, ...counts }) =>
        ({ source: _id, ...counts }) as CatalogueCoverageRow,
    );
  }
}

export const AFFILIATE_CATALOG_PORT_PROVIDER: Provider = {
  provide: AffiliateCatalogPort,
  useFactory: (
    pool: Pool | null | undefined,
    offerModel: Model<Offer>,
  ): AffiliateCatalogPort => {
    if (resolveDataStoreConfig(process.env).store !== 'postgres') {
      return new MongoAffiliateCatalogAdapter(offerModel);
    }
    if (!pool) {
      throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
    }
    return new PostgresAffiliateCatalogAdapter(pool);
  },
  inject: [{ token: POSTGRES_POOL, optional: true }, getModelToken(Offer.name)],
};
