import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FactoryProvider, Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { CustomerBillingAccountPort } from './customer-billing-account.port';
import { MongoCustomerBillingAccountAdapter } from './customer-billing-account.mongo.adapter';
import { PostgresCustomerBillingAccountAdapter } from './customer-billing-account.postgres.adapter';
import { CustomerBillingModule } from './customer-billing.module';
import { GoGoPassBillingLedgerDataModule } from './gogopass-billing-ledger-data.module';
import { MongoGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.mongo.adapter';
import { GoGoPassBillingLedgerPort } from './gogopass-billing-ledger.port';
import { PostgresGoGoPassBillingLedgerAdapter } from './gogopass-billing-ledger.postgres.adapter';
import { MongoGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.mongo.adapter';
import { GoGoPassBillingMemberDataPort } from './gogopass-billing-member-data.port';
import { PostgresGoGoPassBillingMemberDataAdapter } from './gogopass-billing-member-data.postgres.adapter';
import { GoGoPassBillingMemberDataService } from './gogopass-billing-member-data.service';
import {
  GOGOPASS_INDEX_READINESS_PORT_PROVIDER,
  MongoGoGoPassIndexReadinessAdapter,
} from './gogopass-index-readiness.mongo.adapter';
import { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';
import { PostgresGoGoPassIndexReadinessAdapter } from './gogopass-index-readiness.postgres.adapter';
import { RevenueCatConfigurationModule } from './revenuecat-configuration.module';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';
import {
  FakeIndexConnection,
  FakeLedgerModel,
  FakeUserModel,
} from './testing/fake-customer-billing-store';

/**
 * #6404 Part 1b: the four ports are wired where their services live, each to
 * its MongoDB adapter, and each adapter takes the model it reads by its own
 * token: every model token gets its own stand-in, so an adapter whose
 * `@InjectModel` tokens were crossed sends its read to the wrong one and
 * fails here, in CI.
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

const HEX = '6404c0b10d00000000000001';

describe('customer-billing port wiring (#6404 Part 1b)', () => {
  it.each<
    [string, object, abstract new (...args: never[]) => unknown, Provider]
  >([
    [
      'CustomerBillingModule',
      CustomerBillingModule,
      CustomerBillingAccountPort,
      MongoCustomerBillingAccountAdapter,
    ],
    [
      'CustomerBillingModule',
      CustomerBillingModule,
      GoGoPassBillingLedgerPort,
      MongoGoGoPassBillingLedgerAdapter,
    ],
    [
      'GoGoPassBillingLedgerDataModule',
      GoGoPassBillingLedgerDataModule,
      GoGoPassBillingMemberDataPort,
      MongoGoGoPassBillingMemberDataAdapter,
    ],
    [
      'RevenueCatConfigurationModule',
      RevenueCatConfigurationModule,
      GoGoPassIndexReadinessPort,
      MongoGoGoPassIndexReadinessAdapter,
    ],
  ])(
    '%s imports DataAccessModule, wires %s via createStorePortProvider, and does not export it',
    (_name, mod, port, mongoAdapter) => {
      expect(importsOf(mod)).toContain(DataAccessModule);
      const providers = providersOf(mod);
      expect(providers).toContain(mongoAdapter);
      expect(findFactoryProvider(providers, port)).toBeDefined();
      expect(exportsOf(mod)).not.toContain(port);
      expect(exportsOf(mod)).not.toContain(mongoAdapter);
    },
  );

  it('RevenueCatConfigurationModule keeps GOGOPASS_INDEX_READINESS_PORT_PROVIDER shape for Mongo compatibility', () => {
    expect(GOGOPASS_INDEX_READINESS_PORT_PROVIDER).toStrictEqual({
      provide: GoGoPassIndexReadinessPort,
      useClass: MongoGoGoPassIndexReadinessAdapter,
    });
    expect(exportsOf(RevenueCatConfigurationModule)).not.toContain(
      GOGOPASS_INDEX_READINESS_PORT_PROVIDER,
    );
  });

  it('switches billing account, ledger, member data, and index readiness ports on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const prevDataStore = process.env.DATA_STORE;
    const prevPostgresUrl = process.env.POSTGRES_URL;
    const billingProviders = providersOf(CustomerBillingModule);
    const ledgerDataProviders = providersOf(GoGoPassBillingLedgerDataModule);
    const configProviders = providersOf(RevenueCatConfigurationModule);
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildAll = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(User.name), useValue: new FakeUserModel() },
          {
            provide: getModelToken(GoGoPassBillingEvent.name),
            useValue: new FakeLedgerModel(),
          },
          {
            provide: getConnectionToken(),
            useValue: new FakeIndexConnection(),
          },
          MongoCustomerBillingAccountAdapter,
          findFactoryProvider(billingProviders, CustomerBillingAccountPort),
          MongoGoGoPassBillingLedgerAdapter,
          findFactoryProvider(billingProviders, GoGoPassBillingLedgerPort),
          MongoGoGoPassBillingMemberDataAdapter,
          findFactoryProvider(
            ledgerDataProviders,
            GoGoPassBillingMemberDataPort,
          ),
          MongoGoGoPassIndexReadinessAdapter,
          findFactoryProvider(configProviders, GoGoPassIndexReadinessPort),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await buildAll(null);
      expect(mongoRef.get(CustomerBillingAccountPort)).toBeInstanceOf(
        MongoCustomerBillingAccountAdapter,
      );
      expect(mongoRef.get(GoGoPassBillingLedgerPort)).toBeInstanceOf(
        MongoGoGoPassBillingLedgerAdapter,
      );
      expect(mongoRef.get(GoGoPassBillingMemberDataPort)).toBeInstanceOf(
        MongoGoGoPassBillingMemberDataAdapter,
      );
      expect(mongoRef.get(GoGoPassIndexReadinessPort)).toBeInstanceOf(
        MongoGoGoPassIndexReadinessAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await buildAll(fakePool);
      expect(pgRef.get(CustomerBillingAccountPort)).toBeInstanceOf(
        PostgresCustomerBillingAccountAdapter,
      );
      expect(pgRef.get(GoGoPassBillingLedgerPort)).toBeInstanceOf(
        PostgresGoGoPassBillingLedgerAdapter,
      );
      expect(pgRef.get(GoGoPassBillingMemberDataPort)).toBeInstanceOf(
        PostgresGoGoPassBillingMemberDataAdapter,
      );
      expect(pgRef.get(GoGoPassIndexReadinessPort)).toBeInstanceOf(
        PostgresGoGoPassIndexReadinessAdapter,
      );

      await expect(buildAll(null)).rejects.toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevDataStore;
      if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevPostgresUrl;
    }
  });

  async function build<T>(
    providers: Provider[],
    token: abstract new (...args: never[]) => T,
  ) {
    const users = new FakeUserModel();
    const ledger = new FakeLedgerModel();
    const connection = new FakeIndexConnection();
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: null },
        ...providers,
        { provide: getModelToken(User.name), useValue: users },
        { provide: getModelToken(GoGoPassBillingEvent.name), useValue: ledger },
        { provide: getConnectionToken(), useValue: connection },
      ],
    }).compile();
    return { port: moduleRef.get(token), users, ledger, connection };
  }

  /**
   * The four service files of Part 1b, and the entitlement service since
   * #6404 Part 6, were listed one by one; since the webhook and the refresh
   * moved (#6404 Part 5), the whole folder is listed instead, so a model
   * injected into any of its files outside an adapter fails `lint:ci`, and
   * the stage-1 audit counts the module as behind the layer. Read as the
   * stage-1 audit reads the list.
   */
  it("lists the folder, and no file of it, on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(
      entries.filter((entry) => entry.startsWith('customer-billing')),
    ).toStrictEqual(['customer-billing']);
  });

  it('the account adapter reads User by its own token', async () => {
    const { port, users, ledger } = await build(
      [
        MongoCustomerBillingAccountAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          CustomerBillingAccountPort,
        ),
      ],
      CustomerBillingAccountPort,
    );
    await port.findAccount(HEX);
    expect(users.calls.map((call) => call.method)).toStrictEqual(['findById']);
    expect(ledger.calls).toStrictEqual([]);
  });

  it('the ledger adapter reads members from User and writes and lists the ledger by its own token', async () => {
    const { port, users, ledger } = await build(
      [
        MongoGoGoPassBillingLedgerAdapter,
        findFactoryProvider(
          providersOf(CustomerBillingModule),
          GoGoPassBillingLedgerPort,
        ),
      ],
      GoGoPassBillingLedgerPort,
    );
    await port.findMembersByAppUserIds([
      '6404abcd-0000-4000-8000-0000000000d1',
    ]);
    expect(users.calls.map((call) => call.method)).toStrictEqual(['find']);
    expect(ledger.calls).toStrictEqual([]);
    ledger.indexList = [];
    await port.listLedgerIndexes();
    await port.insertEvent({ event_id: 'synthetic-wiring' } as never);
    expect(ledger.calls.map((call) => call.method)).toStrictEqual([
      'collection.indexes',
      'create',
    ]);
    expect(users.calls).toHaveLength(1);
  });

  it('the member data adapter reads the account from User and the rows from the ledger by their own tokens', async () => {
    const { port, users, ledger } = await build(
      [
        MongoGoGoPassBillingMemberDataAdapter,
        findFactoryProvider(
          providersOf(GoGoPassBillingLedgerDataModule),
          GoGoPassBillingMemberDataPort,
        ),
      ],
      GoGoPassBillingMemberDataPort,
    );
    await port.findAccount(HEX);
    expect(users.calls.map((call) => call.method)).toStrictEqual(['findById']);
    expect(ledger.calls).toStrictEqual([]);
    const key = { userId: HEX, revenueCatAppUserId: undefined };
    await port.memberRowsNewestFirst(key, 0, 20);
    await port.countMemberRows(key);
    await port.firstTrialRow(key);
    await port.memberRowsOldestFirst(key);
    await port.memberActivityRows(key, { eventTypes: ['renewal'] }, 20);
    await port.countMemberActivityRows(key, { eventTypes: ['renewal'] });
    expect(ledger.calls.map((call) => call.method)).toStrictEqual([
      'find',
      'countDocuments',
      'findOne',
      'find',
      'find',
      'countDocuments',
    ]);
    expect(users.calls).toHaveLength(1);
  });

  it('the readiness adapter lists indexes through the connection', async () => {
    const { port, connection, users, ledger } = await build(
      [GOGOPASS_INDEX_READINESS_PORT_PROVIDER as Provider],
      GoGoPassIndexReadinessPort,
    );
    connection.collections.set('users', []);
    await expect(port.listIndexes('users')).resolves.toStrictEqual([]);
    expect(connection.calls.map((call) => call.args)).toStrictEqual([
      ['users'],
    ]);
    expect(users.calls).toStrictEqual([]);
    expect(ledger.calls).toStrictEqual([]);
  });

  it('hands the member reader its port through dependency injection', async () => {
    const users = new FakeUserModel();
    users.docs.push({ _id: new Types.ObjectId(HEX) });
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: null },
        GoGoPassBillingMemberDataService,
        MongoGoGoPassBillingMemberDataAdapter,
        findFactoryProvider(
          providersOf(GoGoPassBillingLedgerDataModule),
          GoGoPassBillingMemberDataPort,
        ),
        { provide: getModelToken(User.name), useValue: users },
        {
          provide: getModelToken(GoGoPassBillingEvent.name),
          useValue: new FakeLedgerModel(),
        },
      ],
    }).compile();
    await expect(
      moduleRef.get(GoGoPassBillingMemberDataService).gatherForUser(HEX),
    ).resolves.toStrictEqual({ goGoPassBilling: [] });
    expect(users.calls.map((call) => call.method)).toStrictEqual(['findById']);
  });
});
