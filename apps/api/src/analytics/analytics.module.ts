import { Global, Module } from '@nestjs/common';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import { AnalyticsService } from './analytics.service';
import { FeatureFlagsService } from './feature-flags.service';

@Global()
@Module({
  imports: [PdpaModule],
  providers: [AnalyticsService, FeatureFlagsService],
  exports: [AnalyticsService, FeatureFlagsService],
})
export class AnalyticsModule {}
