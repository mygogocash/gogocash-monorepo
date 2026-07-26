import { MODULE_METADATA } from '@nestjs/common/constants';
import { PointModule } from 'src/point/point.module';
import { WithdrawModule } from 'src/withdraw/withdraw.module';
import { AnalyticsModule } from './analytics.module';
import { AnalyticsService } from './analytics.service';

describe('AnalyticsModule provider boundary', () => {
  it.each([PointModule, WithdrawModule])(
    '%s imports AnalyticsModule without redeclaring AnalyticsService',
    (consumerModule) => {
      const imports =
        Reflect.getMetadata(MODULE_METADATA.IMPORTS, consumerModule) ?? [];
      const providers =
        Reflect.getMetadata(MODULE_METADATA.PROVIDERS, consumerModule) ?? [];

      expect(imports).toContain(AnalyticsModule);
      expect(providers).not.toContain(AnalyticsService);
    },
  );
});
