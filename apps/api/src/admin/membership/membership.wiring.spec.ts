import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import type { FactoryProvider, Provider } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { createRevenueCatOptions } from 'src/customer-billing/revenuecat.options';
import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminModule } from '../admin.module';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  MEMBERSHIP_PORT_PROVIDER,
  MongoMembershipAdapter,
} from './membership.mongo.adapter';
import { MembershipPort } from './membership.port';
import { PostgresMembershipAdapter } from './membership.postgres.adapter';
import { MembershipService } from './membership.service';
import { MembershipTier } from './schemas/membership-tier.schema';
import { Membership } from './schemas/membership.schema';
import { fakeMembershipStores } from './testing/fake-membership-store';

/**
 * #6402 Part 21: the membership port and the transaction port are wired as
 * production wires them. `AdminModule` lists both providers and imports the
 * data-access module, the service takes the two ports and injects no model,
 * and the adapter gets the model of each of its own tokens: each model token
 * has its own stand-in, so a crossed `@InjectModel` sends a call to the wrong
 * stand-in and fails here.
 */

const THAI_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

async function wired() {
  const stores = fakeMembershipStores();
  const startSession = jest.fn(
    (stores.connection as { startSession: () => Promise<unknown> })
      .startSession,
  );
  const recordedSessions: unknown[] = [];
  const appendRequired = jest.fn(
    async (_entry: unknown, tx: TransactionToken) => {
      recordedSessions.push(mongoSessionOf(tx));
    },
  );
  const moduleRef = await Test.createTestingModule({
    providers: [
      MembershipService,
      MEMBERSHIP_PORT_PROVIDER,
      TRANSACTION_PORT_PROVIDER,
      { provide: getConnectionToken(), useValue: { startSession } },
      { provide: getModelToken(User.name), useValue: stores.userModel },
      {
        provide: getModelToken(MembershipTier.name),
        useValue: stores.tierModel,
      },
      {
        provide: getModelToken(Membership.name),
        useValue: stores.membershipModel,
      },
      {
        provide: AdminActivityService,
        useValue: { appendRequiredInTx: appendRequired },
      },
      { provide: REVENUECAT_OPTIONS, useValue: createRevenueCatOptions({}) },
    ],
  }).compile();
  return {
    moduleRef,
    stores,
    startSession,
    appendRequired,
    recordedSessions,
    service: moduleRef.get(MembershipService),
  };
}

/** The models the calls reached, in order. */
const modelsOf = (stores: ReturnType<typeof fakeMembershipStores>) =>
  stores.calls.map((call) => `${call.model}.${call.method}`);

const VALID_POSTGRES_URL =
  'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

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
    throw new Error(`FactoryProvider for ${token.name} not found`);
  }
  return found;
}

describe("the membership port's wiring (#6402 Part 21)", () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('lists the service, the store-switched membership port and the transaction port in AdminModule, which imports the data-access module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as Provider[];
    expect(providers).toContain(MembershipService);
    expect(providers).toContain(MongoMembershipAdapter);
    expect(findFactoryProvider(providers, MembershipPort)).toBeDefined();
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
      expect.arrayContaining([DataAccessModule]),
    );
  });

  it('switches MembershipPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as Provider[];
    const stores = fakeMembershipStores();
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(User.name), useValue: stores.userModel },
          {
            provide: getModelToken(MembershipTier.name),
            useValue: stores.tierModel,
          },
          {
            provide: getModelToken(Membership.name),
            useValue: stores.membershipModel,
          },
          MongoMembershipAdapter,
          findFactoryProvider(providers, MembershipPort),
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(MembershipPort)).toBeInstanceOf(MongoMembershipAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(MembershipPort)).toBeInstanceOf(PostgresMembershipAdapter);

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('gives the service its two ports and no model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      MembershipService,
    ) as unknown[];
    expect(params).toHaveLength(4);
    expect(params[0]).toBe(MembershipPort);
    expect(params[1]).toBe(AdminActivityService);
    expect(params[3]).toBe(TransactionPort);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, MembershipService) ??
        []) as Array<{ index: number; param: unknown }>
    ).map((entry) => [entry.index, entry.param]);
    expect(declared).toEqual([[2, REVENUECAT_OPTIONS]]);
  });

  it('provides the membership port by its MongoDB adapter, and the transaction port by its own', async () => {
    const { moduleRef } = await wired();
    expect(moduleRef.get(MembershipPort)).toBeInstanceOf(
      MongoMembershipAdapter,
    );
    expect(moduleRef.get(TransactionPort)).toBeInstanceOf(
      MongoTransactionAdapter,
    );
  });

  it('reads the tiers from the tier model of its own token', async () => {
    const { service, stores } = await wired();
    stores.insert({ tiers: [{ _id: new Types.ObjectId(), name: 'Gold' }] });

    await expect(service.getTiers()).resolves.toEqual([
      expect.objectContaining({ name: 'Gold' }),
    ]);
    expect(modelsOf(stores)).toEqual(['MembershipTier.find']);
  });

  it('reads the members from the User model, and counts the memberships on the Membership model, of their own tokens', async () => {
    const { service, stores } = await wired();
    const member = new Types.ObjectId();
    stores.insert({
      members: [{ _id: member, market: 'TH' }],
      memberships: [
        { _id: new Types.ObjectId(), user_id: member, status: 'active' },
      ],
    });

    await expect(service.getStats(THAI_TEAM)).resolves.toEqual({
      active_memberships: 1,
      new_this_month: 0,
    });
    expect(modelsOf(stores)).toEqual([
      'User.find',
      'Membership.countDocuments',
      'Membership.countDocuments',
    ]);
  });

  it('runs a tier save in a transaction of the connection, on the tier model of its own token, its event on the run session', async () => {
    const { service, stores, startSession, appendRequired, recordedSessions } =
      await wired();

    const created = await service.createTier(
      { name: 'Basic' } as never,
      {
        id: 'admin-1',
        label: 'ops',
      } as never,
    );

    expect(startSession).toHaveBeenCalledTimes(1);
    expect(modelsOf(stores)).toEqual(['MembershipTier.create']);
    expect(stores.storedTierIds()).toEqual([
      (created._id as Types.ObjectId).toHexString(),
    ]);
    expect(appendRequired).toHaveBeenCalledTimes(1);
    const session = await startSession.mock.results[0].value;
    expect(recordedSessions).toEqual([session]);
  });

  it('lists the memberships on the Membership model of its own token', async () => {
    const { service, stores } = await wired();

    await service.getMembers({}, HQ_ACCESS);

    expect(modelsOf(stores)).toEqual([
      'Membership.find',
      'Membership.countDocuments',
    ]);
  });
});
