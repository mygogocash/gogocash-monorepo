import { Injectable, type Provider } from '@nestjs/common';
import { getConnectionToken, InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  PartnerArchiveReadPort,
  type PartnerArchiveMonthRead,
} from './partner-archive-read.port';
import { PostgresPartnerArchiveReadAdapter } from './partner-archive-read.postgres.adapter';
import {
  readPartnerRereadArchiveMonth,
  type ArchiveReadDb,
} from './partner-reread-archive';

@Injectable()
export class MongoPartnerArchiveReadAdapter extends PartnerArchiveReadPort {
  constructor(@InjectConnection() private readonly connection: Connection) {
    super();
  }

  async readMonth(month: string): Promise<PartnerArchiveMonthRead> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('partner_archive_db_unavailable');
    }
    return readPartnerRereadArchiveMonth(db as unknown as ArchiveReadDb, month);
  }
}

export const PARTNER_ARCHIVE_READ_PORT_PROVIDER: Provider = {
  provide: PartnerArchiveReadPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getConnectionToken(), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    connection?: Connection,
  ): PartnerArchiveReadPort => {
    if (resolveDataStoreConfig(process.env).dataStore === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresPartnerArchiveReadAdapter(pool);
    }
    if (!connection) {
      throw new Error(
        'MongoPartnerArchiveReadAdapter requires a Mongoose connection when DATA_STORE is not postgres.',
      );
    }
    return new MongoPartnerArchiveReadAdapter(connection);
  },
};
