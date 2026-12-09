import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { RateLimitGuard } from '../auth/rate-limit.guard';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { DataAccessModule } from '../data-access/data-access.module';
import { createStorePortProvider } from '../data-access/postgres/store-provider';
import { InvolveModule } from '../involve/involve.module';
import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from '../withdraw/schemas/feeRate.schema';
import { CommissionsXtraScheduler } from './commissions-xtra.scheduler';
import { CommissionsXtraSyncController } from './commissions-xtra-sync.controller';
import { CommissionsXtraSyncService } from './commissions-xtra-sync.service';
import { ExploreController } from './explore.controller';
import { ExploreService } from './explore.service';
import { MongoInvolveXtraAdapter } from './involve-xtra.mongo.adapter';
import { InvolveXtraPort } from './involve-xtra.port';
import { PostgresInvolveXtraAdapter } from './involve-xtra.postgres.adapter';
import {
  InvolveCampaign,
  InvolveCampaignSchema,
} from './schemas/involve-campaign.schema';
import { InvolveShop, InvolveShopSchema } from './schemas/involve-shop.schema';

// #586 / #504 — Involve Commission Xtra (shops + vouchers) subsystem.
// PR1 added the schemas; PR2 adds the sync service, cron scheduler, and the
// admin break-glass manual trigger. /explore serving + app surfacing follow.
// AnalyticsService resolves via the @Global AnalyticsModule (app.module).
@Module({
  imports: [
    // AuthAdminGuard on the manual-trigger controller injects JwtService.
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    // InvolveService (exported by InvolveModule) supplies the shared Involve
    // Bearer-token cache used for CX auth (REQ-CFG-1).
    InvolveModule,
    DataAccessModule,
    MongooseModule.forFeature([
      { name: InvolveShop.name, schema: InvolveShopSchema },
      { name: InvolveCampaign.name, schema: InvolveCampaignSchema },
      // Read-only, for REQ-DM-3 offerId resolution.
      { name: Offer.name, schema: OfferSchema },
      // Read only: the explore member rate uses Fee Structure's system percent.
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  controllers: [CommissionsXtraSyncController, ExploreController],
  providers: [
    ...createStorePortProvider(
      InvolveXtraPort,
      MongoInvolveXtraAdapter,
      (pool) => new PostgresInvolveXtraAdapter(pool),
    ),
    CommissionsXtraSyncService,
    CommissionsXtraScheduler,
    ExploreService,
    AuthAdminGuard,
    RateLimitGuard,
  ],
  exports: [
    MongooseModule,
    InvolveXtraPort,
    CommissionsXtraSyncService,
    ExploreService,
  ],
})
export class InvolveXtraModule {}
