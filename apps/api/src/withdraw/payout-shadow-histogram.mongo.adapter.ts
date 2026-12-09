import { Injectable, type Provider } from '@nestjs/common';
import { getConnectionToken, InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';
import type { Pool } from 'pg';

import type {
  PayoutIdentifierField,
  PayoutIdentifierReason,
} from '@gogocash/contracts';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  PayoutShadowHistogramStorePort,
  type PayoutShadowRejectionDay,
} from './payout-shadow-histogram.port';
import { PostgresPayoutShadowHistogramAdapter } from './payout-shadow-histogram.postgres.adapter';
import { PAYOUT_SHADOW_COLLECTION } from './payout-shadow-histogram.store';

type ShadowDoc = {
  _id: string;
  day: string;
  dto: string;
  field: PayoutIdentifierField;
  reason: PayoutIdentifierReason;
  count: number;
  updatedAt: Date;
  expiresAt: Date;
};

/**
 * #6405 Part 8: the only file that holds the payout shadow histogram's
 * collection. Each method sends the command `MongoPayoutShadowHistogramStore`
 * sent on main, call for call.
 */
@Injectable()
export class MongoPayoutShadowHistogramAdapter extends PayoutShadowHistogramStorePort {
  constructor(@InjectConnection() private readonly connection: Connection) {
    super();
  }

  async countRejection(
    row: PayoutShadowRejectionDay,
    at: Date,
    expiresAt: Date,
  ): Promise<void> {
    await this.col().updateOne(
      { _id: row._id },
      {
        $inc: { count: 1 },
        $set: {
          updatedAt: at,
          expiresAt,
        },
        $setOnInsert: {
          day: row.day,
          dto: row.dto,
          field: row.field,
          reason: row.reason,
        },
      },
      { maxTimeMS: 2_000, upsert: true },
    );
  }

  async ensureIndexes(): Promise<void> {
    await this.col().createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
    await this.col().createIndex({ day: 1, field: 1, reason: 1 });
  }

  private col() {
    return this.connection.collection<ShadowDoc>(PAYOUT_SHADOW_COLLECTION);
  }
}

export const PAYOUT_SHADOW_HISTOGRAM_STORE_PORT_PROVIDER: Provider = {
  provide: PayoutShadowHistogramStorePort,
  useFactory: (
    pool?: Pool | null,
    connection?: Connection,
  ): PayoutShadowHistogramStorePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresPayoutShadowHistogramAdapter(pool);
    }
    if (!connection) {
      throw new Error(
        'Mongoose Connection is required when DATA_STORE is mongo',
      );
    }
    return new MongoPayoutShadowHistogramAdapter(connection);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getConnectionToken(), optional: true },
  ],
};
