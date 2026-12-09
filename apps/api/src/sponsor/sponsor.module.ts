import { Module, forwardRef } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { AuthModule } from 'src/auth/auth.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import {
  AttributionEvent,
  AttributionEventSchema,
} from './schemas/attribution-event.schema';
import {
  SponsorAccount,
  SponsorAccountSchema,
} from './schemas/sponsor-account.schema';
import {
  SponsorCampaign,
  SponsorCampaignSchema,
} from './schemas/sponsor-campaign.schema';
import {
  SponsorInvoice,
  SponsorInvoiceSchema,
} from './schemas/sponsor-invoice.schema';
import { SponsorLink, SponsorLinkSchema } from './schemas/sponsor-link.schema';
import {
  SponsoredMission,
  SponsoredMissionSchema,
} from './schemas/sponsored-mission.schema';
import { MongoSponsorAdminAdapter } from './sponsor-admin.mongo.adapter';
import { SponsorAdminPort } from './sponsor-admin.port';
import { PostgresSponsorAdminAdapter } from './sponsor-admin.postgres.adapter';
import { SponsorAdminController } from './sponsor.admin.controller';
import { SponsorAttributionModule } from './sponsor-attribution.module';
import { SponsorGoController } from './sponsor-go.controller';
import { MongoSponsorGoAdapter } from './sponsor-go.mongo.adapter';
import { SponsorGoPort } from './sponsor-go.port';
import { PostgresSponsorGoAdapter } from './sponsor-go.postgres.adapter';
import { SponsorGoService } from './sponsor-go.service';
import { SponsorMissionsController } from './sponsor-missions.controller';
import { SponsorPartnerEventsController } from './sponsor-partner-events.controller';
import { MongoSponsorPartnerEventsAdapter } from './sponsor-partner-events.mongo.adapter';
import { SponsorPartnerEventsPort } from './sponsor-partner-events.port';
import { PostgresSponsorPartnerEventsAdapter } from './sponsor-partner-events.postgres.adapter';
import { SponsorPartnerEventsService } from './sponsor-partner-events.service';
import { SponsorService } from './sponsor.service';
import { TrackingTapModule } from 'src/tracking-tap/tracking-tap.module';

/**
 * GoGoQuest Sponsor & Partner Connect — MVP-E (#2464 / #2465) + MVP-S (#2467).
 *
 * Admin CRUD + GET /go/:code + public live Quest-board feed + confirmed-CPA
 * + concierge `POST /v1/partner/events` (OpenQuok HMAC + SY-7). Portal /
 * self-serve partner keys remain #2468.
 *
 * Importers: app.module.ts. Involve imports SponsorAttributionModule only
 * (leaf — avoids Involve→Sponsor→Affiliate→Optimise TDZ cycle).
 * Affected API: /admin/sponsors/*, GET /go/:code, GET /sponsor/missions/live,
 * POST /v1/partner/events.
 */
@Module({
  imports: [
    AuthModule,
    DataAccessModule,
    AdminRoleModule,
    AdminScopeModule,
    AdminActivityModule,
    forwardRef(() => AffiliateModule),
    SponsorAttributionModule,
    TrackingTapModule,
    MongooseModule.forFeature([
      { name: SponsorAccount.name, schema: SponsorAccountSchema },
      { name: SponsorCampaign.name, schema: SponsorCampaignSchema },
      { name: SponsoredMission.name, schema: SponsoredMissionSchema },
      { name: SponsorLink.name, schema: SponsorLinkSchema },
      { name: AttributionEvent.name, schema: AttributionEventSchema },
      { name: SponsorInvoice.name, schema: SponsorInvoiceSchema },
      // OptionalFirebaseAuthGuard → FirebaseAuthGuard needs User model.
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [
    SponsorAdminController,
    SponsorGoController,
    SponsorMissionsController,
    SponsorPartnerEventsController,
  ],
  providers: [
    ...createStorePortProvider(
      SponsorAdminPort,
      MongoSponsorAdminAdapter,
      (pool) => new PostgresSponsorAdminAdapter(pool),
    ),
    SponsorService,
    ...createStorePortProvider(
      SponsorGoPort,
      MongoSponsorGoAdapter,
      (pool) => new PostgresSponsorGoAdapter(pool),
    ),
    SponsorGoService,
    ...createStorePortProvider(
      SponsorPartnerEventsPort,
      MongoSponsorPartnerEventsAdapter,
      (pool) => new PostgresSponsorPartnerEventsAdapter(pool),
    ),
    SponsorPartnerEventsService,
    JwtService,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
    FirebaseAuthGuard,
    OptionalFirebaseAuthGuard,
  ],
  exports: [SponsorAttributionModule, MongooseModule],
})
export class SponsorModule {}
