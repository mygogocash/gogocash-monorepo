import { Module } from '@nestjs/common';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';

import { createRevenueCatOptions } from './revenuecat.options';
import { REVENUECAT_OPTIONS } from './revenuecat.types';
import { MongoGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.mongo.adapter';
import { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';
import { PostgresGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.postgres.adapter';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';

@Module({
  imports: [DataAccessModule],
  providers: [
    GoGoPassIndexReadinessService,
    ...createStorePortProvider(
      GoGoPassIndexReadinessPort,
      MongoGoGoPassIndexReadinessAdapter,
      (pool) => new PostgresGoGoPassIndexReadinessAdapter(pool),
    ),
    {
      provide: REVENUECAT_OPTIONS,
      useFactory: createRevenueCatOptions,
    },
  ],
  exports: [GoGoPassIndexReadinessService, REVENUECAT_OPTIONS],
})
export class RevenueCatConfigurationModule {}
