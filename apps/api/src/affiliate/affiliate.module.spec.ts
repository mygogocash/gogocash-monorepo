import { AffiliateModule } from './affiliate.module';
import { MultiLinkRateRefreshCron } from './multi-link-rate-refresh.cron';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';
import { CatalogueAutoReturnService } from './catalogue-auto-return.service';
import { CatalogueDailyRunCron } from './catalogue-daily-run.cron';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';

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

  /**
   * #3112 S2/S3. The auto-return is injected @Optional() into the Involve
   * provider and its audit trail and email @Optional() into the service, so a
   * dropped registration or import would fail silently.
   */
  it('registers the auto-return and the daily 05:00 catalogue run', () => {
    const providers = Reflect.getMetadata('providers', AffiliateModule) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        CatalogueAutoReturnService,
        CatalogueDailyRunCron,
      ]),
    );
  });

  it('imports the audit trail and the ops alerts the auto-return uses', () => {
    const imports = Reflect.getMetadata('imports', AffiliateModule) ?? [];
    expect(imports).toEqual(
      expect.arrayContaining([AdminActivityModule, OpsAlertModule]),
    );
  });
});
