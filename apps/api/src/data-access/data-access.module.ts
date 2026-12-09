import { Inject, Module, type OnApplicationShutdown } from '@nestjs/common';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from '../config/data-store.config';

/**
 * The process's one Postgres pool. Null while the store is Mongo, which
 * opens no Postgres connection.
 */
export const POSTGRES_POOL = Symbol('POSTGRES_POOL');

/**
 * Owns that pool for one Nest process (#6408 Part 3b-2). The modules that
 * register the transaction port import it explicitly, not as a global
 * module, so a spec that builds one of those modules gets the same pool.
 * Both the API and the worker boot one AppModule, so each process opens
 * one pool.
 *
 * The pool ends in `onApplicationShutdown`, where Mongoose closes its
 * connection, and not in `onModuleDestroy`. `close()` runs every
 * `onModuleDestroy` first, then every `beforeApplicationShutdown`, where
 * `@nestjs/schedule` stops the crons, and `onApplicationShutdown` last. A
 * worker cron that began a transaction in the gap would find the pool ended
 * (#6696 review, L7).
 */
@Module({
  providers: [
    {
      provide: POSTGRES_POOL,
      useFactory: (): Pool | null => {
        if (resolveDataStoreConfig(process.env).store !== 'postgres') {
          return null;
        }
        // Lazy require keeps `pg` unloaded on a Mongo boot (#6696 review, L1).
        const { createPostgresPool } =
          require('./postgres/postgres-pool') as typeof import('./postgres/postgres-pool');
        return createPostgresPool(process.env);
      },
    },
  ],
  exports: [POSTGRES_POOL],
})
export class DataAccessModule implements OnApplicationShutdown {
  constructor(@Inject(POSTGRES_POOL) private readonly pool: Pool | null) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.pool) await this.pool.end();
  }
}
