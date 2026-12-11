import {
  Inject,
  Module,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';

import { MongoRateLimitHitStore } from './mongo-rate-limit.store';
import { PostgresRateLimitHitStore } from './postgres-rate-limit.store';
import { setSharedRateLimitStore } from './rate-limit.store';

/**
 * Installs the shared hit store (`MongoRateLimitHitStore` by default, or
 * `PostgresRateLimitHitStore` when `DATA_STORE=postgres`) as the process-wide
 * rate-limit budget so every `RateLimitGuard` shares one map across replicas.
 * Tests leave NODE_ENV=test so this module does not steal the per-Reflector
 * in-memory isolation the guard specs rely on.
 */
@Module({
  imports: [DataAccessModule],
  providers: [MongoRateLimitHitStore],
  exports: [MongoRateLimitHitStore],
})
export class RateLimitSharedModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    private readonly store: MongoRateLimitHitStore,
    @Optional()
    @Inject(POSTGRES_POOL)
    private readonly pgPool: Pool | null = null,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'test') return;
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!this.pgPool) {
        throw new Error(
          'PostgresRateLimitHitStore requires POSTGRES_POOL when DATA_STORE=postgres',
        );
      }
      setSharedRateLimitStore(new PostgresRateLimitHitStore(this.pgPool));
      return;
    }
    await this.store.ensureIndexes();
    setSharedRateLimitStore(this.store);
  }

  onModuleDestroy(): void {
    setSharedRateLimitStore(undefined);
  }
}
