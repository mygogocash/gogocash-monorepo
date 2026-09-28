import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import {
  MembershipTier,
  MembershipTierSchema,
} from 'src/admin/membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { CustomerBillingController } from './customer-billing.controller';
import { createCustomerBillingOptions } from './customer-billing.options';
import { CustomerBillingService } from './customer-billing.service';
import {
  CUSTOMER_BILLING_OPTIONS,
  CUSTOMER_BILLING_PROVIDER,
} from './customer-billing.types';
import { RevenueCatApiEntitlementProvider } from './revenuecat-entitlement.provider';
import { RevenueCatWebhookController } from './revenuecat-webhook.controller';
import { RevenueCatWebhookService } from './revenuecat-webhook.service';
import {
  RevenueCatWebhookInbox,
  RevenueCatWebhookInboxSchema,
} from './schemas/revenuecat-webhook-inbox.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from './schemas/gogopass-enrollment-permit.schema';
import { REVENUECAT_ENTITLEMENT_PROVIDER } from './revenuecat.types';
import { StripeCustomerBillingProvider } from './stripe-customer-billing.provider';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';
import { RevenueCatConfigurationModule } from './revenuecat-configuration.module';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import { GoGoPassValuePreviewService } from './gogopass-value-preview.service';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import {
  createGoGoPassBillingLedgerOptions,
  GOGOPASS_BILLING_LEDGER_OPTIONS,
} from './gogopass-billing-ledger.options';
import { GoGoPassReconciliationService } from './gogopass-reconciliation.service';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from './schemas/gogopass-billing-ledger.schema';

@Module({
  imports: [
    RevenueCatConfigurationModule,
    QuestTaskEngineModule,
    // Daily GoGoPass reconciliation alerts (paid_not_member, member_not_paid).
    OpsAlertModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
      { name: Quest.name, schema: QuestSchema },
      // Read-only, for the value preview (the caller's own history).
      { name: Point.name, schema: PointSchema },
      { name: Withdraw.name, schema: WithdrawSchema },
      {
        name: GoGoPassEnrollmentPermit.name,
        schema: GoGoPassEnrollmentPermitSchema,
      },
      {
        name: RevenueCatWebhookInbox.name,
        schema: RevenueCatWebhookInboxSchema,
      },
      { name: GoGoPassBillingEvent.name, schema: GoGoPassBillingEventSchema },
    ]),
  ],
  controllers: [CustomerBillingController, RevenueCatWebhookController],
  providers: [
    CustomerBillingService,
    CustomerEntitlementService,
    GoGoPassValuePreviewService,
    RevenueCatWebhookService,
    RevenueCatEntitlementRefreshService,
    GoGoPassBillingLedgerService,
    GoGoPassReconciliationService,
    RateLimitGuard,
    JwtService,
    {
      provide: GOGOPASS_BILLING_LEDGER_OPTIONS,
      useFactory: createGoGoPassBillingLedgerOptions,
    },
    {
      provide: CUSTOMER_BILLING_OPTIONS,
      useFactory: createCustomerBillingOptions,
    },
    {
      provide: CUSTOMER_BILLING_PROVIDER,
      useClass: StripeCustomerBillingProvider,
    },
    {
      provide: REVENUECAT_ENTITLEMENT_PROVIDER,
      useClass: RevenueCatApiEntitlementProvider,
    },
  ],
})
export class CustomerBillingModule {}
