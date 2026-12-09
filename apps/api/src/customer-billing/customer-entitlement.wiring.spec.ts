import 'reflect-metadata';
import type { FactoryProvider, Provider } from '@nestjs/common';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { MembershipTier } from 'src/admin/membership/schemas/membership-tier.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Quest } from 'src/point/schemas/quest.schema';
import { QuestTaskTransactionService } from 'src/quest-task-engine/quest-task-transaction.service';
import { User } from 'src/user/schemas/user.schema';
import { CustomerBillingModule } from './customer-billing.module';
import { MongoCustomerEntitlementAdapter } from './customer-entitlement.mongo.adapter';
import { CustomerEntitlementPort } from './customer-entitlement.port';
import { PostgresCustomerEntitlementAdapter } from './customer-entitlement.postgres.adapter';
import { CustomerEntitlementService } from './customer-entitlement.service';
import { GoGoPassIndexReadinessService } from './gogopass-index-readiness.service';
import {
  REVENUECAT_ENTITLEMENT_PROVIDER,
  REVENUECAT_OPTIONS,
} from './revenuecat.types';
import { GoGoPassEnrollmentPermit } from './schemas/gogopass-enrollment-permit.schema';
import { fakeEntitlementStore } from './testing/fake-customer-entitlement-store';

/**
 * #6404 Part 6: the entitlement port is wired where its service lives, to its
 * MongoDB adapter; the adapter takes each model by its own token (every
 * token gets its own stand-in, so crossed `@InjectModel` tokens send a read
 * to the wrong collection and fail here, in CI); and the service gets the
 * port through dependency injection and asks for no model.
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

const HEX = '6404c0b60100000000000001';
const TIER_HEX = '6404c0b60200000000000001';
const RC = '6404abcd-0000-4000-8000-000000000001';
const NOW = new Date('2026-11-22T05:00:00.000Z');

const MODEL_TOKENS = {
  users: getModelToken(User.name),
  tiers: getModelToken(MembershipTier.name),
  memberships: getModelToken(Membership.name),
  permits: getModelToken(GoGoPassEnrollmentPermit.name),
  quests: getModelToken(Quest.name),
};

function modelProviders(store: ReturnType<typeof fakeEntitlementStore>) {
  return [
    { provide: MODEL_TOKENS.users, useValue: store.users },
    { provide: MODEL_TOKENS.tiers, useValue: store.tiers },
    { provide: MODEL_TOKENS.memberships, useValue: store.memberships },
    { provide: MODEL_TOKENS.permits, useValue: store.permits },
    { provide: MODEL_TOKENS.quests, useValue: store.quests },
  ];
}

describe('customer entitlement port wiring (#6404 Part 6)', () => {
  it('CustomerBillingModule imports DataAccessModule, wires the port beside the service, and exports neither the port nor its adapter', () => {
    expect(importsOf(CustomerBillingModule)).toContain(DataAccessModule);
    const providers = providersOf(CustomerBillingModule);
    expect(providers).toContain(CustomerEntitlementService);
    expect(providers).toContain(MongoCustomerEntitlementAdapter);
    expect(
      findFactoryProvider(providers, CustomerEntitlementPort),
    ).toBeDefined();
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      CustomerEntitlementPort,
    );
    expect(exportsOf(CustomerBillingModule)).not.toContain(
      MongoCustomerEntitlementAdapter,
    );
  });

  it('switches CustomerEntitlementPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const prevDataStore = process.env.DATA_STORE;
    const prevPostgresUrl = process.env.POSTGRES_URL;
    const providers = providersOf(CustomerBillingModule);
    const store = fakeEntitlementStore();
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildPort = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          MongoCustomerEntitlementAdapter,
          findFactoryProvider(providers, CustomerEntitlementPort),
          ...modelProviders(store),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await buildPort(null);
      expect(mongoRef.get(CustomerEntitlementPort)).toBeInstanceOf(
        MongoCustomerEntitlementAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await buildPort(fakePool);
      expect(pgRef.get(CustomerEntitlementPort)).toBeInstanceOf(
        PostgresCustomerEntitlementAdapter,
      );

      await expect(buildPort(null)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevDataStore;
      if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPostgresUrl;
    }
  });

  it('the service asks for the port first and for no model token', () => {
    const designed = Reflect.getMetadata(
      'design:paramtypes',
      CustomerEntitlementService,
    ) as unknown[];
    expect(designed[0]).toBe(CustomerEntitlementPort);
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        CustomerEntitlementService,
      ) as Array<{ param: unknown }>) ?? []
    ).map((dep) => dep.param);
    expect(declared).toHaveLength(2);
    expect(declared).toEqual(
      expect.arrayContaining([
        REVENUECAT_ENTITLEMENT_PROVIDER,
        REVENUECAT_OPTIONS,
      ]),
    );
    for (const token of Object.values(MODEL_TOKENS)) {
      expect(declared).not.toContain(token);
    }
  });

  it('the adapter reads and writes each collection through its own model token', async () => {
    const store = fakeEntitlementStore();
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: null },
        MongoCustomerEntitlementAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          CustomerEntitlementPort,
        ),
        ...modelProviders(store),
      ],
    }).compile();
    const port = moduleRef.get(CustomerEntitlementPort);
    expect(port).toBeInstanceOf(MongoCustomerEntitlementAdapter);

    await port.findBillingMember(HEX);
    await port.findEnrollmentTier(TIER_HEX);
    await port.findMembership(HEX);
    await port.findPermit(HEX);
    await port.countIncompatibleQuests(NOW);
    expect(store.log.map((call) => [call.model, call.method])).toStrictEqual([
      ['users', 'findById'],
      ['membershiptiers', 'findById'],
      ['memberships', 'findOne'],
      ['gogopass_enrollment_permits', 'findOne'],
      ['quests', 'countDocuments'],
    ]);
  });

  it('hands the service its port through dependency injection', async () => {
    const store = fakeEntitlementStore();
    store.users.docs.push({
      _id: new Types.ObjectId(HEX),
      revenuecat_app_user_id: RC,
    });
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: null },
        CustomerEntitlementService,
        MongoCustomerEntitlementAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          CustomerEntitlementPort,
        ),
        ...modelProviders(store),
        {
          provide: QuestTaskTransactionService,
          useValue: { enabled: false },
        },
        {
          provide: REVENUECAT_ENTITLEMENT_PROVIDER,
          useValue: {
            getEntitlement: () => {
              throw new Error('no provider call while RevenueCat is off');
            },
          },
        },
        {
          provide: REVENUECAT_OPTIONS,
          useValue: { enabled: false, entitlementId: 'gogopass' },
        },
        {
          provide: GoGoPassIndexReadinessService,
          useValue: { assertReady: async () => undefined },
        },
      ],
    }).compile();
    await expect(
      moduleRef.get(CustomerEntitlementService).getSubscriptionStatus(HEX, NOW),
    ).resolves.toStrictEqual({
      enabled: false,
      entitlementId: 'gogopass',
      isActive: false,
      status: 'disabled',
    });
    expect(store.log.map((call) => [call.model, call.method])).toStrictEqual([
      ['users', 'findById'],
      ['memberships', 'findOne'],
    ]);
  });
});
