import 'reflect-metadata';
import type { FactoryProvider, Provider } from '@nestjs/common';
import { getModelToken, MongooseModule } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { User } from 'src/user/schemas/user.schema';
import { CustomerBillingModule } from './customer-billing.module';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { GoGoPassBillingLedgerPort } from './gogopass-billing-ledger.port';
import { GoGoPassBillingLedgerService } from './gogopass-billing-ledger.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER } from './revenuecat-webhook-inbox.mongo.adapter';
import { RevenueCatWebhookService } from './revenuecat-webhook.service';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';
import { RevenueCatWebhookInbox } from './schemas/revenuecat-webhook-inbox.schema';
import { REVENUECAT_OPTIONS } from './revenuecat.types';

describe('customer billing wiring (#4069)', () => {
  it('registers the ledger writer and its event model in the real module', () => {
    const providers: unknown[] = Reflect.getMetadata(
      'providers',
      CustomerBillingModule,
    );
    expect(providers).toContain(GoGoPassBillingLedgerService);

    const imports: unknown[] = Reflect.getMetadata(
      'imports',
      CustomerBillingModule,
    );
    const modelProviders = imports
      .filter(
        (entry) => (entry as { module?: unknown }).module === MongooseModule,
      )
      .flatMap((entry) => (entry as { providers: unknown[] }).providers);
    expect(modelProviders).toContainEqual(
      expect.objectContaining({
        provide: getModelToken(GoGoPassBillingEvent.name),
      }),
    );
  });

  it('hands the ledger to the webhook service through dependency injection, not undefined', async () => {
    const billingProviders =
      (Reflect.getMetadata('providers', CustomerBillingModule) as Provider[]) ??
      [];
    const ledgerPortProvider = billingProviders.find(
      (entry): entry is FactoryProvider<GoGoPassBillingLedgerPort> =>
        typeof entry === 'object' &&
        entry !== null &&
        'provide' in entry &&
        entry.provide === GoGoPassBillingLedgerPort &&
        'useFactory' in entry,
    );
    if (!ledgerPortProvider) {
      throw new Error('missing factory provider for GoGoPassBillingLedgerPort');
    }
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: null },
        RevenueCatWebhookService,
        REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
        GoGoPassBillingLedgerService,
        MongoGoGoPassBillingLedgerAdapter,
        ledgerPortProvider,
        { provide: REVENUECAT_OPTIONS, useValue: {} },
        { provide: CustomerEntitlementService, useValue: {} },
        { provide: GoGoPassIndexReadinessService, useValue: {} },
        { provide: getModelToken(RevenueCatWebhookInbox.name), useValue: {} },
        { provide: getModelToken(GoGoPassBillingEvent.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: {} },
      ],
    }).compile();

    const service = moduleRef.get(RevenueCatWebhookService);
    expect(service['billingLedger']).toBeInstanceOf(
      GoGoPassBillingLedgerService,
    );
  });
});
