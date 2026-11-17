import { Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import type { Pool } from 'pg';

import { createPostgresPool } from './postgres/postgres-pool';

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
 */
@Module({
  providers: [
    {
      provide: POSTGRES_POOL,
      useFactory: (): Pool | null => createPostgresPool(process.env),
    },
  ],
  exports: [POSTGRES_POOL],
})
export class DataAccessModule implements OnModuleDestroy {
  constructor(@Inject(POSTGRES_POOL) private readonly pool: Pool | null) {}

  async onModuleDestroy(): Promise<void> {
    if (this.pool) await this.pool.end();
  }
}
