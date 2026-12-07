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
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { CustomerEntitlementPort } from './customer-entitlement.port';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { MongoCustomerEntitlementAdapter } from './customer-entitlement.mongo.adapter';
import { PostgresCustomerEntitlementAdapter } from './customer-entitlement.postgres.adapter';
import { CustomerBillingAccountPort } from './customer-billing-account.port';
import { MongoCustomerBillingAccountAdapter } from './customer-billing-account.mongo.adapter';
import { PostgresCustomerBillingAccountAdapter } from './customer-billing-account.postgres.adapter';
import { CustomerBillingController } from './customer-billing.controller';
import { createCustomerBillingOptions } from './customer-billing.options';
import { CustomerBillingService } from './customer-billing.service';
import { GoGoPassBillingLedgerPort } from './gogopass-billing-ledger.port';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { PostgresGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.postgres.adapter';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import {
  CUSTOMER_BILLING_OPTIONS,
  CUSTOMER_BILLING_PROVIDER,
} from './customer-billing.types';
import { RevenueCatApiEntitlementProvider } from './revenuecat-entitlement.provider';
import { RevenueCatWebhookController } from './revenuecat-webhook.controller';
import { MongoRevenueCatWebhookInboxAdapter } from './revenuecat-webhook-inbox.mongo.adapter';
import { RevenueCatWebhookInboxPort } from './revenuecat-webhook-inbox.port';
import { PostgresRevenueCatWebhookInboxAdapter } from './revenuecat-webhook-inbox.postgres.adapter';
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
import { RevenueCatEntitlementRefreshPort } from './revenuecat-entitlement-refresh.port';
import { MongoRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.mongo.adapter';
import { PostgresRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.postgres.adapter';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';
import { RevenueCatConfigurationModule } from './revenuecat-configuration.module';
import { QuestTaskEngineModule } from 'src/quest-task-engine/quest-task-engine.module';
import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';

@Module({
  imports: [
    DataAccessModule,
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
    ...createStorePortProvider(
      CustomerBillingAccountPort,
      MongoCustomerBillingAccountAdapter,
      (pool) => new PostgresCustomerBillingAccountAdapter(pool),
    ),
    CustomerEntitlementService,
    ...createStorePortProvider(
      CustomerEntitlementPort,
      MongoCustomerEntitlementAdapter,
      (pool) => new PostgresCustomerEntitlementAdapter(pool),
    ),
    RevenueCatWebhookService,
    ...createStorePortProvider(
      RevenueCatWebhookInboxPort,
      MongoRevenueCatWebhookInboxAdapter,
      (pool) => new PostgresRevenueCatWebhookInboxAdapter(pool),
    ),
    GoGoPassBillingLedgerService,
    ...createStorePortProvider(
      GoGoPassBillingLedgerPort,
      MongoGoGoPassBillingLedgerAdapter,
      (pool) => new PostgresGoGoPassBillingLedgerAdapter(pool),
    ),
    RevenueCatEntitlementRefreshService,
    ...createStorePortProvider(
      RevenueCatEntitlementRefreshPort,
      MongoRevenueCatEntitlementRefreshAdapter,
      (pool) => new PostgresRevenueCatEntitlementRefreshAdapter(pool),
    ),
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
