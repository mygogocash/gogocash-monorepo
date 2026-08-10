import { Module } from '@nestjs/common';
import { createRevenueCatOptions } from './revenuecat.options';
import { REVENUECAT_OPTIONS } from './revenuecat.types';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';

@Module({
  providers: [
    GoGoPassIndexReadinessService,
    {
      provide: REVENUECAT_OPTIONS,
      useFactory: createRevenueCatOptions,
    },
  ],
  exports: [GoGoPassIndexReadinessService, REVENUECAT_OPTIONS],
})
export class RevenueCatConfigurationModule {}
