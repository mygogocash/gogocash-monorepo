import { AffiliateModule } from './affiliate.module';
import { MultiLinkRateRefreshCron } from './multi-link-rate-refresh.cron';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';

describe('AffiliateModule', () => {
  /** An unregistered cron never fires and logs nothing — a silent failure. */
  it('registers the daily multi-link rate refresh and its schedule', () => {
    const providers = Reflect.getMetadata('providers', AffiliateModule) ?? [];

    expect(providers).toEqual(
      expect.arrayContaining([
        MultiLinkRateRefreshService,
        MultiLinkRateRefreshCron,
      ]),
    );
  });
});
