import { Module } from '@nestjs/common';

import { DataAccessModule } from '../../data-access.module';
import { PostgresExpirySweepCron } from './postgres-expiry-sweep.cron';
import { PostgresExpirySweepService } from './postgres-expiry-sweep.service';

/**
 * Registers the table-driven PostgreSQL retention sweep and its cron trigger (#6421).
 */
@Module({
  imports: [DataAccessModule],
  providers: [PostgresExpirySweepService, PostgresExpirySweepCron],
  exports: [PostgresExpirySweepService],
})
export class PostgresExpirySweepModule {}
