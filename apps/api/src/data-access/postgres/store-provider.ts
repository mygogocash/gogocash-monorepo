import type { Provider, Type } from '@nestjs/common';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';

import { POSTGRES_POOL } from '../data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../transaction.mongo.adapter';

/**
 * Registers `mongoAdapterClass` alongside a factory provider for `port` that
 * follows `DATA_STORE`. When `DATA_STORE` is unset or `mongo`, Nest returns
 * the MongoDB adapter with no Postgres work. When `DATA_STORE=postgres`, it
 * builds the Postgres adapter on `POSTGRES_POOL` and fails closed if the pool
 * is missing (never falling back to MongoDB).
 */
export function createStorePortProvider<TPort>(
  port: abstract new (...args: never[]) => TPort,
  mongoAdapterClass: Type<TPort>,
  createPostgresAdapter: (pool: Pool) => TPort,
): Provider[] {
  return [
    mongoAdapterClass,
    {
      provide: port,
      useFactory: (
        pool: Pool | null | undefined,
        mongoAdapter: TPort,
      ): TPort => {
        if (resolveDataStoreConfig(process.env).store !== 'postgres') {
          return mongoAdapter;
        }
        if (!pool) {
          throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        }
        return createPostgresAdapter(pool);
      },
      inject: [{ token: POSTGRES_POOL, optional: true }, mongoAdapterClass],
    },
  ];
}
