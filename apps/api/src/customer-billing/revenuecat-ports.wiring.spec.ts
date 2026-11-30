import 'reflect-metadata';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { CustomerBillingModule } from './customer-billing.module';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import {
  MongoRevenueCatEntitlementRefreshAdapter,
  REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER,
} from './revenuecat-entitlement-refresh.mongo.adapter';
import { RevenueCatEntitlementRefreshPort } from './revenuecat-entitlement-refresh.port';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';
import {
  MongoRevenueCatWebhookInboxAdapter,
  REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
} from './revenuecat-webhook-inbox.mongo.adapter';
import { RevenueCatWebhookInboxPort } from './revenuecat-webhook-inbox.port';
import { RevenueCatWebhookService } from './revenuecat-webhook.service';
import { REVENUECAT_OPTIONS } from './revenuecat.types';
import { GoGoPassEnrollmentPermit } from './schemas/gogopass-enrollment-permit.schema';
import { RevenueCatWebhookInbox } from './schemas/revenuecat-webhook-inbox.schema';
import { fakeRevenueCatStore } from './testing/fake-revenuecat-store';

/**
 * #6404 Part 5: the webhook's inbox port and the refresh's port are wired
 * where their services live, each to its MongoDB adapter; each adapter takes
 * each model by its own token (every token gets its own stand-in, so crossed
 * `@InjectModel` tokens send a read to the wrong collection and fail here,
 * in CI); and each service gets its port through dependency injection and
 * asks for no model.
 */
const providersOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as unknown[]) ?? [];
const exportsOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? [];

const NOW = new Date('2026-11-29T05:00:00.000Z');
const LEASE = '6404abcd-0000-4000-8000-000000000001';

const MODEL_TOKENS = {
  inbox: getModelToken(RevenueCatWebhookInbox.name),
  memberships: getModelToken(Membership.name),
  permits: getModelToken(GoGoPassEnrollmentPermit.name),
};

function modelProviders(store: ReturnType<typeof fakeRevenueCatStore>) {
  return [
    { provide: MODEL_TOKENS.inbox, useValue: store.inbox },
    { provide: MODEL_TOKENS.memberships, useValue: store.memberships },
    { provide: MODEL_TOKENS.permits, useValue: store.permits },
  ];
}

const declaredTokens = (service: object): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, service) as Array<{
      param: unknown;
    }>) ?? []
  ).map((dep) => dep.param);

describe('RevenueCat webhook and refresh port wiring (#6404 Part 5)', () => {
  it.each([
    [
      'the webhook',
      RevenueCatWebhookService,
      REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
      RevenueCatWebhookInboxPort,
    ],
    [
      'the refresh',
      RevenueCatEntitlementRefreshService,
      REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER,
      RevenueCatEntitlementRefreshPort,
    ],
  ])(
    'CustomerBillingModule provides the port of %s beside its service, and exports neither the port nor its provider',
    (_name, service, provider, port) => {
      const providers = providersOf(CustomerBillingModule);
      expect(providers).toContain(service);
      expect(providers).toContain(provider);
      expect(exportsOf(CustomerBillingModule)).not.toContain(port);
      expect(exportsOf(CustomerBillingModule)).not.toContain(provider);
    },
  );

  it.each([
    [
      REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
      RevenueCatWebhookInboxPort,
      MongoRevenueCatWebhookInboxAdapter,
    ],
    [
      REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER,
      RevenueCatEntitlementRefreshPort,
      MongoRevenueCatEntitlementRefreshAdapter,
    ],
  ])('maps the port to its MongoDB adapter', (provider, port, adapter) => {
    expect(provider).toStrictEqual({ provide: port, useClass: adapter });
  });

  it.each([
    [
      'RevenueCatWebhookService',
      RevenueCatWebhookService,
      RevenueCatWebhookInboxPort,
    ],
    [
      'RevenueCatEntitlementRefreshService',
      RevenueCatEntitlementRefreshService,
      RevenueCatEntitlementRefreshPort,
    ],
  ])(
    '%s requires its port first and asks for no model token',
    (_name, service, port) => {
      const designed = Reflect.getMetadata(
        'design:paramtypes',
        service,
      ) as unknown[];
      expect(designed[0]).toBe(port);
      expect(
        Reflect.getMetadata(OPTIONAL_DEPS_METADATA, service) ?? [],
      ).not.toContain(0);
      expect(declaredTokens(service)).toStrictEqual([REVENUECAT_OPTIONS]);
    },
  );

  it('the adapters read and write each collection through its own model token', async () => {
    const store = fakeRevenueCatStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
        REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER,
        ...modelProviders(store),
      ],
    }).compile();
    const inbox = moduleRef.get(RevenueCatWebhookInboxPort);
    const refresh = moduleRef.get(RevenueCatEntitlementRefreshPort);
    expect(inbox).toBeInstanceOf(MongoRevenueCatWebhookInboxAdapter);
    expect(refresh).toBeInstanceOf(MongoRevenueCatEntitlementRefreshAdapter);

    await inbox.findEvent('delivery');
    await inbox.claim({
      eventId: 'delivery',
      leaseId: LEASE,
      now: NOW,
      expiresAt: NOW,
    });
    await refresh.findMembershipsDue({
      verifiedBefore: NOW,
      entitlementId: 'gogopass',
      environment: 'production',
      productIds: ['gogopass-monthly'],
      tierId: '6404c0b50100000000000001',
      limit: 100,
    });
    await refresh.findPendingPurchases(100);
    expect(store.log.map((call) => [call.model, call.method])).toStrictEqual([
      ['revenuecat_webhook_inbox', 'findOne'],
      ['revenuecat_webhook_inbox', 'findOneAndUpdate'],
      ['memberships', 'find'],
      ['gogopass_enrollment_permits', 'find'],
    ]);
  });

  it('hands each service its port through dependency injection', async () => {
    const store = fakeRevenueCatStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        RevenueCatWebhookService,
        REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
        RevenueCatEntitlementRefreshService,
        REVENUECAT_ENTITLEMENT_REFRESH_PORT_PROVIDER,
        ...modelProviders(store),
        {
          provide: CustomerEntitlementService,
          useValue: {
            reconcilePurchaseStartedAppUserId: () => {
              throw new Error('no purchase is pending');
            },
            syncByAppUserIds: () => {
              throw new Error('no membership is due');
            },
          },
        },
        { provide: GoGoPassIndexReadinessService, useValue: {} },
        {
          provide: REVENUECAT_OPTIONS,
          useValue: {
            acceptedEnvironment: 'production',
            enabled: true,
            entitlementId: 'gogopass',
            productIds: ['gogopass-monthly'],
            tierId: '6404c0b50100000000000001',
          },
        },
      ],
    }).compile();

    expect(moduleRef.get(RevenueCatWebhookService)['inbox']).toBeInstanceOf(
      MongoRevenueCatWebhookInboxAdapter,
    );
    await expect(
      moduleRef.get(RevenueCatEntitlementRefreshService).runRefresh(NOW),
    ).resolves.toStrictEqual({ failed: 0, scanned: 0, succeeded: 0 });
    expect(store.log.map((call) => [call.model, call.method])).toStrictEqual([
      ['memberships', 'find'],
      ['gogopass_enrollment_permits', 'find'],
    ]);
  });
});
