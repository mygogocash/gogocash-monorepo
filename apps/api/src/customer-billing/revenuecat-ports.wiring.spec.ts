import 'reflect-metadata';
import type { FactoryProvider, Provider } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { CustomerBillingModule } from './customer-billing.module';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import { MongoRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.mongo.adapter';
import { RevenueCatEntitlementRefreshPort } from './revenuecat-entitlement-refresh.port';
import { PostgresRevenueCatEntitlementRefreshAdapter } from './revenuecat-entitlement-refresh.postgres.adapter';
import { RevenueCatEntitlementRefreshService } from './revenuecat-entitlement-refresh.service';
import {
  MongoRevenueCatWebhookInboxAdapter,
  REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER,
} from './revenuecat-webhook-inbox.mongo.adapter';
import { RevenueCatWebhookInboxPort } from './revenuecat-webhook-inbox.port';
import { PostgresRevenueCatWebhookInboxAdapter } from './revenuecat-webhook-inbox.postgres.adapter';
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
const importsOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod) as unknown[]) ?? [];
const providersOf = (mod: object): Provider[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, mod) as Provider[]) ?? [];
const exportsOf = (mod: object): unknown[] =>
  (Reflect.getMetadata(MODULE_METADATA.EXPORTS, mod) as unknown[]) ?? [];

function findFactoryProvider<T>(
  providers: Provider[],
  token: abstract new (...args: never[]) => T,
): FactoryProvider<T> {
  const found = providers.find(
    (entry): entry is FactoryProvider<T> =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
  if (!found) {
    throw new Error(`missing factory provider for ${token.name}`);
  }
  return found;
}

const VALID_POSTGRES_URL = [
  'postgresql://test_user',
  ':test_password',
  '@db.example.test:5432/gogocash?sslmode=verify-full',
].join('');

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
  it('CustomerBillingModule provides RevenueCatWebhookInboxPort via createStorePortProvider and exports neither', () => {
    expect(importsOf(CustomerBillingModule)).toContain(DataAccessModule);
    const providers = providersOf(CustomerBillingModule);
    expect(providers).toContain(RevenueCatWebhookService);
    expect(providers).toContain(MongoRevenueCatWebhookInboxAdapter);
    expect(
      findFactoryProvider(providers, RevenueCatWebhookInboxPort),
    ).toBeDefined();
    expect(REVENUECAT_WEBHOOK_INBOX_PORT_PROVIDER).toStrictEqual({
      provide: RevenueCatWebhookInboxPort,
      useClass: MongoRevenueCatWebhookInboxAdapter,
    });
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      RevenueCatWebhookInboxPort,
    );
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      MongoRevenueCatWebhookInboxAdapter,
    );
  });

  it('switches RevenueCatWebhookInboxPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const prevDataStore = process.env.DATA_STORE;
    const prevPostgresUrl = process.env.POSTGRES_URL;
    const providers = providersOf(CustomerBillingModule);
    const store = fakeRevenueCatStore();
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildInbox = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          MongoRevenueCatWebhookInboxAdapter,
          findFactoryProvider(providers, RevenueCatWebhookInboxPort),
          ...modelProviders(store),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await buildInbox(null);
      expect(mongoRef.get(RevenueCatWebhookInboxPort)).toBeInstanceOf(
        MongoRevenueCatWebhookInboxAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await buildInbox(fakePool);
      expect(pgRef.get(RevenueCatWebhookInboxPort)).toBeInstanceOf(
        PostgresRevenueCatWebhookInboxAdapter,
      );

      await expect(buildInbox(null)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevDataStore;
      if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPostgresUrl;
    }
  });

  it('CustomerBillingModule imports DataAccessModule, wires RevenueCatEntitlementRefreshPort via createStorePortProvider, and exports neither', () => {
    expect(importsOf(CustomerBillingModule)).toContain(DataAccessModule);
    const providers = providersOf(CustomerBillingModule);
    expect(providers).toContain(RevenueCatEntitlementRefreshService);
    expect(providers).toContain(MongoRevenueCatEntitlementRefreshAdapter);
    expect(
      findFactoryProvider(providers, RevenueCatEntitlementRefreshPort),
    ).toBeDefined();
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      RevenueCatEntitlementRefreshPort,
    );
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      MongoRevenueCatEntitlementRefreshAdapter,
    );
  });

  it('switches RevenueCatEntitlementRefreshPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const prevDataStore = process.env.DATA_STORE;
    const prevPostgresUrl = process.env.POSTGRES_URL;
    const providers = providersOf(CustomerBillingModule);
    const store = fakeRevenueCatStore();
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildRefresh = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          MongoRevenueCatEntitlementRefreshAdapter,
          findFactoryProvider(providers, RevenueCatEntitlementRefreshPort),
          ...modelProviders(store),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await buildRefresh(null);
      expect(mongoRef.get(RevenueCatEntitlementRefreshPort)).toBeInstanceOf(
        MongoRevenueCatEntitlementRefreshAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await buildRefresh(fakePool);
      expect(pgRef.get(RevenueCatEntitlementRefreshPort)).toBeInstanceOf(
        PostgresRevenueCatEntitlementRefreshAdapter,
      );

      await expect(buildRefresh(null)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevDataStore;
      if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPostgresUrl;
    }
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
        { provide: POSTGRES_POOL, useValue: null },
        MongoRevenueCatWebhookInboxAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          RevenueCatWebhookInboxPort,
        ),
        MongoRevenueCatEntitlementRefreshAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          RevenueCatEntitlementRefreshPort,
        ),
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
        { provide: POSTGRES_POOL, useValue: null },
        RevenueCatWebhookService,
        MongoRevenueCatWebhookInboxAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          RevenueCatWebhookInboxPort,
        ),
        RevenueCatEntitlementRefreshService,
        MongoRevenueCatEntitlementRefreshAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          RevenueCatEntitlementRefreshPort,
        ),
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
