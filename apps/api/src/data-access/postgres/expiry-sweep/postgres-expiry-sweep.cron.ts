import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Pool } from 'pg';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { resolveDataStoreConfig } from 'src/config/data-store.config';

import { POSTGRES_POOL } from '../../data-access.module';
import { PostgresExpirySweepService } from './postgres-expiry-sweep.service';

/**
 * Scheduled batched retention sweep for Postgres TTL-equivalent tables (#6421).
 *
 * Runs every 5 minutes on the cron-owning worker when `DATA_STORE=postgres`.
 * Skips immediately under MongoDB or `CRON_ENABLED=false`.
 */
@Injectable()
export class PostgresExpirySweepCron {
  private readonly logger = new Logger(PostgresExpirySweepCron.name);
  private running = false;

  constructor(
    @Optional() @Inject(POSTGRES_POOL) private readonly pool: Pool | null,
    private readonly sweep: PostgresExpirySweepService,
  ) {}

  @Cron('0 */5 * * * *')
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (resolveDataStoreConfig(process.env).store !== 'postgres') return;
    if (!this.pool) {
      this.logger.warn(
        'Skipping Postgres expiry sweep: DATA_STORE=postgres but POSTGRES_POOL is unavailable',
      );
      return;
    }
    if (this.running) return;
    this.running = true;
    try {
      const summary = await this.sweep.sweepAll(this.pool, new Date());
      if (summary.totalDeleted > 0 || summary.failedRules > 0) {
        this.logger.log(
          `Postgres expiry sweep finished: deleted=${summary.totalDeleted} failedRules=${summary.failedRules}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Postgres expiry sweep tick failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  }
}
