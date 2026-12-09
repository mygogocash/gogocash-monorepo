import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import { AnalyticsModule } from 'src/analytics/analytics.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { InvolveModule } from 'src/involve/involve.module';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { TrackingTapModule } from 'src/tracking-tap/tracking-tap.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { GototrackAgentController } from './gototrack-agent.controller';
import { GototrackAgentService } from './gototrack-agent.service';
import { GototrackController } from './gototrack.controller';
import { MongoGototrackAdapter } from './gototrack.mongo.adapter';
import { GototrackPort } from './gototrack.port';
import { PostgresGototrackAdapter } from './gototrack.postgres.adapter';
import { GototrackService } from './gototrack.service';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from './schemas/gototrack-activation-event.schema';
import {
  GototrackDetectionEvent,
  GototrackDetectionEventSchema,
} from './schemas/gototrack-detection-event.schema';
import {
  GototrackMerchant,
  GototrackMerchantSchema,
} from './schemas/gototrack-merchant.schema';
import {
  GototrackScreenshotJob,
  GototrackScreenshotJobSchema,
} from './schemas/gototrack-screenshot-job.schema';
import {
  GototrackUserSettings,
  GototrackUserSettingsSchema,
} from './schemas/gototrack-user-settings.schema';

@Module({
  imports: [
    AnalyticsModule,
    DataAccessModule,
    InvolveModule,
    TrackingTapModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      // The customer catalogue lists every live offer (listCatalogMerchants);
      // injected by the port adapter (#6398 Part 6), not the service.
      { name: Offer.name, schema: OfferSchema },
      { name: GototrackMerchant.name, schema: GototrackMerchantSchema },
      {
        name: GototrackDetectionEvent.name,
        schema: GototrackDetectionEventSchema,
      },
      {
        name: GototrackActivationEvent.name,
        schema: GototrackActivationEventSchema,
      },
      {
        name: GototrackScreenshotJob.name,
        schema: GototrackScreenshotJobSchema,
      },
      { name: GototrackUserSettings.name, schema: GototrackUserSettingsSchema },
    ]),
  ],
  controllers: [GototrackController, GototrackAgentController],
  providers: [
    ...createStorePortProvider(
      GototrackPort,
      MongoGototrackAdapter,
      (pool) => new PostgresGototrackAdapter(pool),
    ),
    GototrackService,
    GototrackAgentService,
    JwtService,
    RateLimitGuard,
  ],
  exports: [GototrackService, GototrackAgentService],
})
export class GototrackModule {}
