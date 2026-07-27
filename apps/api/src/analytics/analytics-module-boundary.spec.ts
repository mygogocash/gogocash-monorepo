import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

  it('C8 > given dead PostHog flag surface > then FeatureFlagsService and flag methods are removed', () => {
    const moduleSource = readFileSync(
      join(__dirname, 'analytics.module.ts'),
      'utf8',
    );
    const serviceSource = readFileSync(
      join(__dirname, 'analytics.service.ts'),
      'utf8',
    );

    expect(moduleSource).not.toContain('FeatureFlagsService');
    expect(moduleSource).not.toContain('feature-flags.service');
    expect(serviceSource).not.toContain('isFeatureEnabled');
    expect(serviceSource).not.toContain('getFeatureFlagPayload');
    expect(serviceSource).not.toContain('compactFlagProperties');
  });
});
