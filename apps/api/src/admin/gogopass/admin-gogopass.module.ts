import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  RevenueCatWebhookInbox,
  RevenueCatWebhookInboxSchema,
} from 'src/customer-billing/schemas/revenuecat-webhook-inbox.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from 'src/withdraw/schemas/gogopass-benefit-redemption.schema';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { AdminGoGoPassController } from './admin-gogopass.controller';
import { AdminGoGoPassService } from './admin-gogopass.service';

/**
 * Read-only GoGoPass admin console (brief slice C1). Self-contained like
 * AdminNotificationModule: its own controller, service and guards, with a
 * `forFeature` for the collections it READS. Re-declaring a model name here
 * yields the same connection-bound model the owning module uses. Every one
 * of these schemas is `autoIndex: false`, so registering them never builds an
 * index at boot; the GoGoPass migrations own those.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: Membership.name, schema: MembershipSchema },
      { name: User.name, schema: UserSchema },
      { name: GoGoPassBillingEvent.name, schema: GoGoPassBillingEventSchema },
      {
        name: RevenueCatWebhookInbox.name,
        schema: RevenueCatWebhookInboxSchema,
      },
      {
        name: GoGoPassBenefitRedemption.name,
        schema: GoGoPassBenefitRedemptionSchema,
      },
    ]),
  ],
  controllers: [AdminGoGoPassController],
  providers: [AdminGoGoPassService, AuthAdminGuard, RolesGuard],
})
export class AdminGoGoPassModule {}
