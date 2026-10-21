import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import {
  PartnerFeedBaseline,
  PartnerFeedBaselineSchema,
} from 'src/affiliate/schemas/partner-feed-baseline.schema';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { PartnerListsController } from './partner-lists.controller';
import { PartnerListsService } from './partner-lists.service';

/**
 * #3112 "accept this list": /admin/partner-lists/*. Self-contained, like
 * BrandGroupingModule: its own controller, service and guards. It registers
 * only the `partner_feed_baselines` model (the same connection-bound model
 * the Involve and Optimise syncs use), so it has no way to hide or show a
 * programme.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: PartnerFeedBaseline.name, schema: PartnerFeedBaselineSchema },
    ]),
  ],
  controllers: [PartnerListsController],
  providers: [PartnerListsService, AuthAdminGuard, RolesGuard],
})
export class PartnerListsModule {}
