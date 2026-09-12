import { Module, forwardRef } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { AuthModule } from 'src/auth/auth.module';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from 'src/auth/optional-firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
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
import { SponsorAdminController } from './sponsor.admin.controller';
import { SponsorAttributionModule } from './sponsor-attribution.module';
import { SponsorGoController } from './sponsor-go.controller';
import { SponsorGoService } from './sponsor-go.service';
import { SponsorMissionsController } from './sponsor-missions.controller';
import { SponsorService } from './sponsor.service';

/**
 * GoGoQuest Sponsor & Partner Connect — MVP-E (#2464 / #2465).
 *
 * Admin CRUD + GET /go/:code + public live Quest-board feed + confirmed-CPA.
 * Do **not** scaffold POST /v1/partner/events (Pim lock — MVP-S #2467).
 *
 * Importers: app.module.ts. Involve imports SponsorAttributionModule only
 * (leaf — avoids Involve→Sponsor→Affiliate→Optimise TDZ cycle).
 * Affected API: /admin/sponsors/*, GET /go/:code, GET /sponsor/missions/live.
 */
@Module({
  imports: [
    AuthModule,
    AdminRoleModule,
    AdminActivityModule,
    forwardRef(() => AffiliateModule),
    SponsorAttributionModule,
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
  ],
  providers: [
    SponsorService,
    SponsorGoService,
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
