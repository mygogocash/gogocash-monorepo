import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { PosthogPersonDeletion } from 'src/analytics/schemas/posthog-person-deletion.schema';
import { SchedulerLock } from 'src/common/scheduler-lock/scheduler-lock.schema';
import { RESEND_CLIENT } from 'src/email/resend.provider';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { NotificationSkipCount } from 'src/notification/schemas/notification-skip-count.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OpsAlertDelivery } from 'src/ops-alert/schemas/ops-alert-delivery.schema';
import { PartnerOrderNotice } from 'src/ops-alert/schemas/partner-order-notice.schema';
import { ScheduledFlowHealth } from 'src/ops-alert/schemas/scheduled-flow-health.schema';
import { SchedulerHeartbeat } from 'src/ops-alert/schemas/scheduler-heartbeat.schema';
import { ShopOrdersWatchRun } from 'src/ops-alert/schemas/shop-orders-watch-run.schema';
import { UntaggedOrderAlertSettings } from 'src/ops-alert/schemas/untagged-order-alert-settings.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { BotFxOutageService } from './bot-fx-outage.service';
import { FallbackFxRefusalAlertService } from './fallback-fx-refusal-alert.service';
import { FxRateStoreService } from './fx-rate-store.service';
import { FxModule } from './fx.module';
import { MongoFxAdapter } from './fx.mongo.adapter';
import { FxPort } from './fx.port';
import { FxRateSnapshot } from './schemas/fx-rate-snapshot.schema';
import { FxSourceHealth } from './schemas/fx-source-health.schema';

const FX_AND_OPS_ALERT_MODEL_NAMES = [
  FxRateSnapshot.name,
  FxSourceHealth.name,
  OpsAlertDelivery.name,
  SchedulerHeartbeat.name,
  SchedulerLock.name,
  ScheduledFlowHealth.name,
  Offer.name,
  Deeplink.name,
  UserAdmin.name,
  Conversion.name,
  FeeRate.name,
  Withdraw.name,
  PartnerOrderNotice.name,
  ShopOrdersWatchRun.name,
  UntaggedOrderAlertSettings.name,
  NotificationSkipCount.name,
  // The daily report's privacy-deletions section (#6645) reads this one.
  PosthogPersonDeletion.name,
] as const;

describe('FxModule DI compilation', () => {
  it('resolves FxPort to MongoFxAdapter and every FX service without a database', async () => {
    let builder = Test.createTestingModule({
      imports: [FxModule],
    })
      .overrideProvider(RESEND_CLIENT)
      .useValue({ emails: { send: jest.fn() } });

    for (const modelName of FX_AND_OPS_ALERT_MODEL_NAMES) {
      builder = builder.overrideProvider(getModelToken(modelName)).useValue({});
    }

    const moduleRef = await builder.compile();

    try {
      expect(moduleRef.get(FxPort)).toBeInstanceOf(MongoFxAdapter);
      expect(moduleRef.get(FxRateStoreService)).toBeInstanceOf(
        FxRateStoreService,
      );
      expect(moduleRef.get(BotFxOutageService)).toBeInstanceOf(
        BotFxOutageService,
      );
      expect(moduleRef.get(FallbackFxRefusalAlertService)).toBeInstanceOf(
        FallbackFxRefusalAlertService,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
