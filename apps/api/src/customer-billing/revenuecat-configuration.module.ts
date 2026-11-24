import { Module } from '@nestjs/common';
import { createRevenueCatOptions } from './revenuecat.options';
import { REVENUECAT_OPTIONS } from './revenuecat.types';
import { GOGOPASS_INDEX_READINESS_PORT_PROVIDER } from './gogopass-index-readiness.mongo.adapter';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';

@Module({
  providers: [
    GoGoPassIndexReadinessService,
    // #6404 Part 1b: the readiness check's raw index reads, on MongoDB. Not
    // exported: every importer reaches them through the service.
    GOGOPASS_INDEX_READINESS_PORT_PROVIDER,
    {
      provide: REVENUECAT_OPTIONS,
      useFactory: createRevenueCatOptions,
    },
  ],
  exports: [GoGoPassIndexReadinessService, REVENUECAT_OPTIONS],
})
export class RevenueCatConfigurationModule {}
