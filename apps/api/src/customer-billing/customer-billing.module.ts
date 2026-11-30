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
import { CUSTOMER_ENTITLEMENT_PORT_PROVIDER } from './customer-entitlement.mongo.adapter';
import { CUSTOMER_BILLING_ACCOUNT_PORT_PROVIDER } from './customer-billing-account.mongo.adapter';
import { CustomerBillingController } from './customer-billing.controller';
import { createCustomerBillingOptions } from './customer-billing.options';
import { CustomerBillingService } from './customer-billing.service';
import { GOGOPASS_BILLING_LEDGER_PORT_PROVIDER } from './gogopass-billing-ledger.mongo.adapter';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import {
  CUSTOMER_BILLING_OPTIONS,
  CUSTOMER_BILLING_PROVIDER,
} from './customer-billing.types';
import { RevenueCatApiEntitlementProvider } from './revenuecat-entitlement.provider';
import { RevenueCatWebhookController } from './revenuecat-webhook.controller';
import { REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER } from './revenuecat-webhook-inbox.mongo.adapter';
import { RevenueCatWebhookService } from './revenuecat-webhook.service';
import {
  RevenueCatWebhookInbox,
  RevenueCatWebhookInboxSchema,
} from './schemas/revenuecat-webhook-inbox.schema';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from './schemas/gogopass-billing-ledger.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from './schemas/gogopass-enrollment-permit.schema';
import { REVENUECAT_ENTITLEMENT_PROVIDER } from './revenuecat.types';
import { StripeCustomerBillingProvider } from './stripe-customer-billing.provider';
import { REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER } from './revenuecat-entitlement-refresh.mongo.adapter';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';
import { RevenueCatConfigurationModule } from './revenuecat-configuration.module';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';

@Module({
  imports: [
    RevenueCatConfigurationModule,
    QuestTaskEngineModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
      { name: Quest.name, schema: QuestSchema },
      {
        name: GoGoPassEnrollmentPermit.name,
        schema: GoGoPassEnrollmentPermitSchema,
      },
      {
        name: RevenueCatWebhookInbox.name,
        schema: RevenueCatWebhookInboxSchema,
      },
      {
        name: GoGoPassBillingEvent.name,
        schema: GoGoPassBillingEventSchema,
      },
    ]),
  ],
  controllers: [CustomerBillingController, RevenueCatWebhookController],
  providers: [
    CustomerBillingService,
    // #6404 Part 1b: the billing service's member read and the ledger
    // writer's three calls, on MongoDB.
    CUSTOMER_BILLING_ACCOUNT_PORT_PROVIDER,
    CustomerEntitlementService,
    // #6404 Part 6: the entitlement service's 29 store calls, on MongoDB.
    CUSTOMER_ENTITLEMENT_PORT_PROVIDER,
    RevenueCatWebhookService,
    // #6404 Part 5: the webhook's seven inbox calls, on MongoDB.
    REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
    GoGoPassBillingLedgerService,
    GOGOPASS_BILLING_LEDGER_PORT_PROVIDER,
    RevenueCatEntitlementRefreshService,
    // #6404 Part 5: the hourly refresh's two reads, on MongoDB.
    REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER,
    RateLimitGuard,
    JwtService,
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
