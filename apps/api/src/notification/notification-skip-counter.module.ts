import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';

import { NOTIFICATION_SKIP_COUNT_PORT_PROVIDER } from './notification-skip-count.mongo.adapter';
import { NotificationSkipCounterService } from './notification-skip-counter.service';
import {
  NotificationSkipCount,
  NotificationSkipCountSchema,
} from './schemas/notification-skip-count.schema';

/**
 * #5813: the one place the skip counter is provided. `NotificationModule`
 * (member messages) and `OpsAlertModule` (ops alerts) both import it, so the
 * two services share one counter and one index-readiness cache, and neither
 * gains a model it does not need. In particular `OpsAlertModule` must not
 * resolve a member model, and this module registers only the counter's own.
 *
 * Both services take the counter as `@Optional()`, so a missing import does not
 * crash bootstrap: it silently counts nothing. The two modules' specs assert
 * the import and that the counter actually arrives.
 *
 * Reads go through `AdminEmailCountsService` (`NotificationCampaignModule`),
 * which registers the model itself, as it does the ledgers'.
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: NotificationSkipCount.name, schema: NotificationSkipCountSchema },
    ]),
  ],
  providers: [
    NOTIFICATION_SKIP_COUNT_PORT_PROVIDER,
    NotificationSkipCounterService,
  ],
  exports: [NotificationSkipCounterService],
})
export class NotificationSkipCounterModule {}
