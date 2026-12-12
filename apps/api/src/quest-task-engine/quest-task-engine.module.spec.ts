jest.mock('src/auth/firebase-admin.provider', () => ({
  getAdminAuth: jest.fn(),
}));

import { type Provider, type Type } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { JwtModule } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { type Connection, Types } from 'mongoose';
import type { Pool } from 'pg';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { NotificationService } from 'src/notification/notification.service';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
  TRANSACTION_PORT_PROVIDER,
} from 'src/data-access/transaction.mongo.adapter';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { MarketAvailabilityService } from 'src/market-availability/market-availability.service';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  CONVERSION_LIFECYCLE_PORT_PROVIDER,
  MongoConversionLifecycleAdapter,
} from './conversion-lifecycle.mongo.adapter';
import { ConversionLifecyclePort } from './conversion-lifecycle.port';
import { PostgresConversionLifecycleAdapter } from './conversion-lifecycle.postgres.adapter';
import { QuestConversionLifecycleService } from './conversion-lifecycle.service';
import { MongoQuestConfigFenceAdapter } from './quest-config-fence.mongo.adapter';
import {
  QUEST_CONFIG_TRANSACTION_PORT,
  QuestConfigFencePort,
} from './quest-config-fence.port';
import { PostgresQuestConfigFenceAdapter } from './quest-config-fence.postgres.adapter';
import { QuestOutboxConsumerService } from './quest-outbox-consumer.service';
import { MongoQuestOutboxDrainAdapter } from './quest-outbox-drain.mongo.adapter';
import {
  QUEST_OUTBOX_DRAIN_TRANSACTION_PORT,
  QuestOutboxDrainPort,
} from './quest-outbox-drain.port';
import { PostgresQuestOutboxDrainAdapter } from './quest-outbox-drain.postgres.adapter';
import { QuestOutboxPort } from './quest-outbox.port';
import {
  MongoQuestReconciliationAdapter,
  QUEST_RECONCILIATION_PORT_PROVIDER,
} from './quest-reconciliation.mongo.adapter';
import { QuestReconciliationPort } from './quest-reconciliation.port';
import { PostgresQuestReconciliationAdapter } from './quest-reconciliation.postgres.adapter';
import { QuestReconciliationService } from './quest-reconciliation.service';
import {
  MongoQuestReferralEarningsAdapter,
  QUEST_REFERRAL_EARNINGS_PORT_PROVIDER,
} from './quest-referral-earnings.mongo.adapter';
import { QuestReferralEarningsPort } from './quest-referral-earnings.port';
import { QuestReferralEarningsService } from './quest-referral-earnings.service';
import {
  MongoQuestReferralProgrammeAdapter,
  QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER,
} from './quest-referral-programme.mongo.adapter';
import { fakeQuestReferralProgrammeStore } from './quest-referral-programme.fake';
import { QuestReferralProgrammePort } from './quest-referral-programme.port';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QuestTaskEngineModule } from './quest-task-engine.module';
import { QuestTaskProgressService } from './quest-task-progress.service';
import { QuestTaskStateInspectorService } from './quest-task-state-inspector.service';
import { QuestTaskTransactionService } from './quest-task-transaction.service';
import {
  AccountRegistrationService,
  REFERRAL_BONUS_SWITCH_PROVIDER,
  REFERRAL_FRIEND_JOINED_NOTIFY,
  REFERRAL_WINDOW_DAYS_PROVIDER,
} from './account-registration.service';
import { AccountRegistrationPort } from './account-registration.port';
import { MongoQuestTaskTransactionAdapter } from './quest-task-transaction.mongo.adapter';
import { QuestTaskTransactionPort } from './quest-task-transaction.port';
import { PostgresQuestTaskTransactionAdapter } from './quest-task-transaction.postgres.adapter';
import { REFERRAL_V2_START_LINE_PROVIDER } from './referral-v2';
import { QuestAccountTransition } from './schemas/quest-account-transition.schema';
import { QuestConversionQuarantine } from './schemas/quest-conversion-quarantine.schema';
import { QuestConversionTransition } from './schemas/quest-conversion-transition.schema';
import { QuestEventIngestion } from './schemas/quest-event-ingestion.schema';
import { QuestOutbox } from './schemas/quest-outbox.schema';
import { QuestSourceConfigFence } from './schemas/quest-source-config-fence.schema';
import { QuestTaskProgress } from './schemas/quest-task-progress.schema';

const VALID_POSTGRES_URL =
  'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

function findFactoryProvider(
  providers: Provider[],
  token: unknown,
): Provider | undefined {
  return providers.find(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
}

describe('QuestTaskEngineModule auth wiring', () => {
  it('owns the Firebase guard and imports the customer JWT module', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as unknown[];
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as Array<{ module?: unknown }>;

    expect(providers).toContain(FirebaseAuthGuard);
    expect(imports.some((entry) => entry?.module === JwtModule)).toBe(true);
  });

  /**
   * #3093 — QuestConversionLifecycleService injects OpsAlertService
   * @Optional() to alert when the merchant-order fence holds back an
   * approval. Optional means a missing import fails SILENTLY: the approval is
   * parked and nobody hears about it, which is the bug this alert closes.
   */
  it('imports the ops alert module for the merchant-order conflict alert', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as unknown[];

    expect(imports).toContain(OpsAlertModule);
  });

  /**
   * #3106 — QuestReconciliationService locks the cashback of an order a
   * verified resolution approves. Its adapter (#6403 Part 3c-2) reads the
   * order through the Conversion model and an Off Max cap's live global limit through the FeeRate model,
   * so both must be registered here.
   */
  it('registers the Conversion and FeeRate models for the cashback lock after a verified resolution', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    ) as Array<{ providers?: Array<{ provide?: unknown }> }>;
    const tokens = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );

    expect(tokens).toEqual(
      expect.arrayContaining([
        getModelToken(Conversion.name),
        getModelToken(FeeRate.name),
      ]),
    );
  });
});

function declaredDependencies(target: object) {
  const deps: Array<{ index: number; param: unknown }> =
    Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? [];
  return [...deps].sort((a, b) => a.index - b.index);
}

describe('QuestTaskEngineModule config fence wiring', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  it('imports DataAccessModule, provides the store-switched fence and the native-session config transaction', async () => {
    const imports: unknown[] = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      QuestTaskEngineModule,
    );
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as Provider[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(MongoQuestConfigFenceAdapter);
    const factoryProvider = findFactoryProvider(
      providers,
      QuestConfigFencePort,
    )!;
    expect(factoryProvider).toBeDefined();
    const txFactoryProvider = findFactoryProvider(
      providers,
      QUEST_CONFIG_TRANSACTION_PORT as unknown as abstract new (
        ...args: never[]
      ) => unknown,
    )!;
    expect(txFactoryProvider).toBeDefined();

    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const modelTokens = [
      Quest,
      QuestSourceConfigFence,
      QuestTaskProgress,
      Point,
      QuestAccountTransition,
      QuestConversionTransition,
    ].map(({ name }) => ({ provide: getModelToken(name), useValue: {} }));

    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getConnectionToken(), useValue: {} },
          ...modelTokens,
          MongoQuestConfigFenceAdapter,
          factoryProvider,
          txFactoryProvider,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(QuestConfigFencePort)).toBeInstanceOf(
      MongoQuestConfigFenceAdapter,
    );
    expect(mongoRef.get(QUEST_CONFIG_TRANSACTION_PORT)).toBeInstanceOf(
      MongoTransactionAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(QuestConfigFencePort)).toBeInstanceOf(
      PostgresQuestConfigFenceAdapter,
    );
    expect(pgRef.get(QUEST_CONFIG_TRANSACTION_PORT)).toBeInstanceOf(
      PostgresTransactionAdapter,
    );
    await pgRef.close();

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('injects each registered model into its own fence adapter slot', () => {
    const tokens = [
      Quest,
      QuestSourceConfigFence,
      QuestTaskProgress,
      Point,
      QuestAccountTransition,
      QuestConversionTransition,
    ].map(({ name }) => getModelToken(name));
    expect(declaredDependencies(MongoQuestConfigFenceAdapter)).toEqual(
      tokens.map((param, index) => ({ index, param })),
    );
    const imports: Array<{ providers?: Array<{ provide?: unknown }> }> =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, QuestTaskEngineModule);
    const registered = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(registered).toEqual(expect.arrayContaining(tokens));
  });

  it('requires the fence port in both services and the native-session transaction in the inspector', () => {
    expect(
      Reflect.getMetadata('design:paramtypes', QuestRevisionFenceService),
    ).toEqual([QuestConfigFencePort]);
    expect(
      Reflect.getMetadata('design:paramtypes', QuestTaskStateInspectorService),
    ).toEqual([
      TransactionPort,
      QuestConfigFencePort,
      QuestTaskTransactionService,
      QuestRevisionFenceService,
    ]);
    expect(declaredDependencies(QuestRevisionFenceService)).toEqual([]);
    expect(declaredDependencies(QuestTaskStateInspectorService)).toEqual([
      { index: 0, param: QUEST_CONFIG_TRANSACTION_PORT },
    ]);
    for (const service of [
      QuestRevisionFenceService,
      QuestTaskStateInspectorService,
    ]) {
      expect(
        Reflect.getMetadata(OPTIONAL_DEPS_METADATA, service) ?? [],
      ).toEqual([]);
    }
  });
});

describe('QuestTaskEngineModule outbox drain wiring (#6403 Part 3c-1)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  it('provides the store-switched drain adapter and the native-session drain transaction', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as Provider[];
    expect(providers).toContain(MongoQuestOutboxDrainAdapter);
    const factoryProvider = findFactoryProvider(
      providers,
      QuestOutboxDrainPort,
    )!;
    expect(factoryProvider).toBeDefined();
    const txFactoryProvider = findFactoryProvider(
      providers,
      QUEST_OUTBOX_DRAIN_TRANSACTION_PORT as unknown as abstract new (
        ...args: never[]
      ) => unknown,
    )!;
    expect(txFactoryProvider).toBeDefined();

    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const modelTokens = [QuestOutbox, QuestEventIngestion, Point].map(
      ({ name }) => ({ provide: getModelToken(name), useValue: {} }),
    );
    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getConnectionToken(), useValue: {} },
          ...modelTokens,
          MongoQuestOutboxDrainAdapter,
          factoryProvider,
          txFactoryProvider,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(QuestOutboxDrainPort)).toBeInstanceOf(
      MongoQuestOutboxDrainAdapter,
    );
    expect(mongoRef.get(QUEST_OUTBOX_DRAIN_TRANSACTION_PORT)).toBeInstanceOf(
      MongoTransactionAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(QuestOutboxDrainPort)).toBeInstanceOf(
      PostgresQuestOutboxDrainAdapter,
    );
    expect(pgRef.get(QUEST_OUTBOX_DRAIN_TRANSACTION_PORT)).toBeInstanceOf(
      PostgresTransactionAdapter,
    );
    await pgRef.close();

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('injects each registered model into its own drain adapter slot', () => {
    const tokens = [QuestOutbox, QuestEventIngestion, Point].map(({ name }) =>
      getModelToken(name),
    );
    expect(declaredDependencies(MongoQuestOutboxDrainAdapter)).toEqual(
      tokens.map((param, index) => ({ index, param })),
    );
    const imports: Array<{ providers?: Array<{ provide?: unknown }> }> =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, QuestTaskEngineModule);
    const registered = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(registered).toEqual(expect.arrayContaining(tokens));
  });

  it('requires the drain port and the native-session transaction in the consumer, and no model', () => {
    const params: unknown[] = Reflect.getMetadata(
      'design:paramtypes',
      QuestOutboxConsumerService,
    );
    expect(params.slice(0, 4)).toEqual([
      TransactionPort,
      QuestOutboxDrainPort,
      QuestTaskProgressService,
      QuestTaskTransactionService,
    ]);
    expect(params).toHaveLength(6);
    expect(declaredDependencies(QuestOutboxConsumerService)).toEqual([
      { index: 0, param: QUEST_OUTBOX_DRAIN_TRANSACTION_PORT },
    ]);
    // Only the mail dependency is optional; neither port is.
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, QuestOutboxConsumerService),
    ).toEqual([5]);
  });
});

describe('QuestTaskEngineModule reconciliation wiring (#6403 Part 3c-2)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  it('provides the store-switched reconciliation adapter', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as Provider[];
    expect(providers).toContain(QUEST_RECONCILIATION_PORT_PROVIDER);
    const factoryProvider = findFactoryProvider(
      providers,
      QuestReconciliationPort,
    )!;
    expect(factoryProvider).toBeDefined();

    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const modelTokens = [
      QuestAccountTransition,
      QuestConversionTransition,
      QuestConversionQuarantine,
      Conversion,
      FeeRate,
    ].map(({ name }) => ({ provide: getModelToken(name), useValue: {} }));
    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getConnectionToken(), useValue: {} },
          ...modelTokens,
          factoryProvider,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(QuestReconciliationPort)).toBeInstanceOf(
      MongoQuestReconciliationAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(QuestReconciliationPort)).toBeInstanceOf(
      PostgresQuestReconciliationAdapter,
    );
    await pgRef.close();

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('injects the connection and each registered model into its own reconciliation adapter slot', () => {
    const models = [
      QuestAccountTransition,
      QuestConversionTransition,
      QuestConversionQuarantine,
      Conversion,
      FeeRate,
    ].map(({ name }) => getModelToken(name));
    expect(declaredDependencies(MongoQuestReconciliationAdapter)).toEqual(
      [getConnectionToken(), ...models].map((param, index) => ({
        index,
        param,
      })),
    );
    const imports: Array<{ providers?: Array<{ provide?: unknown }> }> =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, QuestTaskEngineModule);
    const registered = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(registered).toEqual(expect.arrayContaining(models));
  });

  it('requires the reconciliation port in the service, and no model or connection', () => {
    const params: unknown[] = Reflect.getMetadata(
      'design:paramtypes',
      QuestReconciliationService,
    );
    expect(params).toEqual([
      QuestReconciliationPort,
      QuestOutboxPort,
      QuestConversionLifecycleService,
      QuestTaskTransactionService,
    ]);
    expect(declaredDependencies(QuestReconciliationService)).toEqual([
      { index: 1, param: QuestOutboxPort },
    ]);
  });
});

describe('QuestTaskEngineModule conversion lifecycle wiring (#6403 Part 9b)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  it('provides the store-switched lifecycle adapter over the conversion, journal and quarantine models and the connection', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as Provider[];
    expect(providers).toContain(CONVERSION_LIFECYCLE_PORT_PROVIDER);
    const factoryProvider = findFactoryProvider(
      providers,
      ConversionLifecyclePort,
    )!;
    expect(factoryProvider).toBeDefined();
    expect(declaredDependencies(MongoConversionLifecycleAdapter)).toEqual([
      { index: 0, param: getModelToken(Conversion.name) },
      { index: 1, param: getModelToken(QuestConversionTransition.name) },
      { index: 2, param: getModelToken(QuestConversionQuarantine.name) },
      { index: 3, param: getModelToken(QuestOutbox.name) },
      { index: 4, param: getConnectionToken() },
    ]);

    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;
    const modelTokens = [
      Conversion,
      QuestConversionTransition,
      QuestConversionQuarantine,
      QuestOutbox,
    ].map(({ name }) => ({ provide: getModelToken(name), useValue: {} }));
    const buildModule = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getConnectionToken(), useValue: {} },
          ...modelTokens,
          factoryProvider,
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(ConversionLifecyclePort)).toBeInstanceOf(
      MongoConversionLifecycleAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(ConversionLifecyclePort)).toBeInstanceOf(
      PostgresConversionLifecycleAdapter,
    );
    await pgRef.close();

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('requires the lifecycle port in the service, right after the connection, and no model', () => {
    const paramtypes: unknown[] = Reflect.getMetadata(
      'design:paramtypes',
      QuestConversionLifecycleService,
    );
    expect(paramtypes[1]).toBe(ConversionLifecyclePort);
    // Wave 4D-4c: QuestConversionLifecycleService injects TransactionPort instead of Connection.
    expect(declaredDependencies(QuestConversionLifecycleService)).toEqual([
      { index: 6, param: TransactionPort },
    ]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        QuestConversionLifecycleService,
      ) ?? [],
    ).not.toContain(1);
  });
});

describe('QuestTaskEngineModule referral earnings wiring (#6403 Part 9c, PR B)', () => {
  const models = [Quest, User, QuestTaskProgress].map(({ name }) =>
    getModelToken(name),
  );

  it('provides the Mongo referral earnings adapter over the Quest, User and QuestTaskProgress models', () => {
    const providers: unknown[] = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    );
    expect(providers).toContainEqual(
      expect.objectContaining({
        provide: QuestReferralEarningsPort,
        inject: expect.any(Array),
        useFactory: expect.any(Function),
      }),
    );
    expect(declaredDependencies(MongoQuestReferralEarningsAdapter)).toEqual(
      models.map((param, index) => ({ index, param })),
    );
    const imports: Array<{ providers?: Array<{ provide?: unknown }> }> =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, QuestTaskEngineModule);
    const registered = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(registered).toEqual(expect.arrayContaining(models));
  });

  it('requires the referral earnings port in the service, and no model', () => {
    const params: unknown[] = Reflect.getMetadata(
      'design:paramtypes',
      QuestReferralEarningsService,
    );
    expect(params[0]).toBe(QuestReferralEarningsPort);
    expect(params).toHaveLength(2);
    expect(declaredDependencies(QuestReferralEarningsService)).toEqual([
      { index: 1, param: REFERRAL_V2_START_LINE_PROVIDER },
    ]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        QuestReferralEarningsService,
      ) ?? [],
    ).toEqual([1]);
  });

  it('hands the service the adapter, each model in its own slot', async () => {
    const [quest, user, progress] = models.map((token) => ({ token }));
    const moduleRef = await Test.createTestingModule({
      providers: [
        QUEST_REFERRAL_EARNINGS_PORT_PROVIDER,
        QuestReferralEarningsService,
        { provide: models[0], useValue: quest },
        { provide: models[1], useValue: user },
        { provide: models[2], useValue: progress },
      ],
    }).compile();

    const port = moduleRef.get(QuestReferralEarningsPort);
    expect(port).toBeInstanceOf(MongoQuestReferralEarningsAdapter);
    expect(port).toMatchObject({
      questModel: quest,
      userModel: user,
      progressModel: progress,
    });
    expect(
      (
        moduleRef.get(QuestReferralEarningsService) as unknown as {
          store: unknown;
        }
      ).store,
    ).toBe(port);
    await moduleRef.close();
  });
});

describe('QuestTaskEngineModule referral programme wiring (#6403 Part 9d, PR B)', () => {
  const programmeModel = getModelToken(ReferralProgramme.name);
  const readers = [
    REFERRAL_FRIEND_JOINED_NOTIFY,
    REFERRAL_WINDOW_DAYS_PROVIDER,
    REFERRAL_BONUS_SWITCH_PROVIDER,
    REFERRAL_V2_START_LINE_PROVIDER,
  ];
  const providers = (): Array<{ provide?: unknown; inject?: unknown[] }> =>
    Reflect.getMetadata(MODULE_METADATA.PROVIDERS, QuestTaskEngineModule);

  it('injects the programme port, and no model, into the four programme readers', () => {
    const injects = readers.map(
      (token) => providers().find((entry) => entry?.provide === token)?.inject,
    );
    expect(injects).toEqual([
      [NotificationService, QuestReferralProgrammePort],
      [QuestReferralProgrammePort],
      [QuestReferralProgrammePort],
      [QuestReferralProgrammePort],
    ]);
    expect(
      providers().filter((entry) => entry?.inject?.includes(programmeModel)),
    ).toEqual([]);
  });

  it('provides the Mongo programme adapter over the registered ReferralProgramme model', () => {
    expect(providers()).toContainEqual(
      expect.objectContaining({
        provide: QuestReferralProgrammePort,
        inject: expect.any(Array),
        useFactory: expect.any(Function),
      }),
    );
    expect(declaredDependencies(MongoQuestReferralProgrammeAdapter)).toEqual([
      { index: 0, param: programmeModel },
    ]);
    const imports: Array<{ providers?: Array<{ provide?: unknown }> }> =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, QuestTaskEngineModule);
    const registered = imports.flatMap((entry) =>
      (entry?.providers ?? []).map((provider) => provider?.provide),
    );
    expect(registered).toContain(programmeModel);
  });

  it('hands the adapter the model in its slot', async () => {
    const model = { token: programmeModel };
    const moduleRef = await Test.createTestingModule({
      providers: [
        QUEST_REFERRAL_PROGRAMME_PORT_PROVIDER,
        { provide: programmeModel, useValue: model },
      ],
    }).compile();

    const port = moduleRef.get(QuestReferralProgrammePort);
    expect(port).toBeInstanceOf(MongoQuestReferralProgrammeAdapter);
    expect(port).toMatchObject({ programmeModel: model });
    await moduleRef.close();
  });
});

/*
 * The four programme readers as the module declares them, over the real
 * adapter on the in-memory programme store (#6403 Part 9d, PR B). The Part 9d
 * recordings pin the same answers on real MongoDB.
 */
describe('QuestTaskEngineModule programme readers over the in-memory store (#6403 Part 9d, PR B)', () => {
  type Reader = () => Promise<unknown>;
  const clean = fakeQuestReferralProgrammeStore();
  const broken = fakeQuestReferralProgrammeStore(true);
  const LINE = new Date('2026-10-01T03:00:00.000Z');
  const record = {
    _id: new Types.ObjectId('000000000000000000000030'),
    singleton_key: 'referral-programme',
    friend_purchase_window_days: 30,
    referral_bonus_enabled: true,
    referral_bonus_paused: false,
    referral_v2_started_at: LINE,
  };

  afterAll(async () => {
    await clean.close();
    await broken.close();
  });
  beforeEach(() => clean.reset());

  const factory = (token: symbol) =>
    (
      Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        QuestTaskEngineModule,
      ) as Array<{
        provide?: unknown;
        useFactory?: (...deps: unknown[]) => unknown;
      }>
    ).find((entry) => entry?.provide === token)!.useFactory!;

  function readers(store: typeof clean) {
    const port = new MongoQuestReferralProgrammeAdapter(store.model);
    const dispatched: Array<{ vars?: unknown }> = [];
    const hook = factory(REFERRAL_FRIEND_JOINED_NOTIFY)(
      {
        dispatch: async (input: { vars?: unknown }) => {
          dispatched.push(input);
          return 'sent';
        },
      },
      port,
    ) as (input: {
      userId: string;
      idempotencyKey: string;
      friendBonusEligible: boolean | null;
    }) => Promise<unknown>;
    return {
      notifyVars: async () => {
        await hook({
          userId: 'inviter-1',
          idempotencyKey: 'friend-joined:1',
          friendBonusEligible: true,
        });
        return dispatched[dispatched.length - 1]?.vars;
      },
      window: factory(REFERRAL_WINDOW_DAYS_PROVIDER)(port) as Reader,
      bonusSwitch: factory(REFERRAL_BONUS_SWITCH_PROVIDER)(port) as Reader,
      startLine: factory(REFERRAL_V2_START_LINE_PROVIDER)(port) as Reader,
    };
  }

  it('answers the stored record', async () => {
    await clean.seed([record]);
    const read = readers(clean);

    expect(await read.notifyVars()).toEqual({ inviterReward: 'cash' });
    expect(await read.window()).toBe(30);
    expect(await read.bonusSwitch()).toBe(true);
    expect(await read.startLine()).toEqual(LINE);
  });

  it('promises nothing for a programme on hold', async () => {
    await clean.seed([{ ...record, referral_bonus_paused: true }]);

    expect(await readers(clean).notifyVars()).toEqual({});
  });

  it('answers the fallbacks for an empty store', async () => {
    const read = readers(clean);

    expect(await read.notifyVars()).toEqual({ inviterReward: 'cash' });
    expect(await read.window()).toBe(90);
    expect(await read.bonusSwitch()).toBe(false);
    expect(await read.startLine()).toBeNull();
  });

  it('rejects a refused read with the store error, and the hook sends the message that promises nothing', async () => {
    const read = readers(broken);

    expect(await read.notifyVars()).toEqual({});
    await expect(read.window()).rejects.toMatchObject({ code: 2 });
    await expect(read.bonusSwitch()).rejects.toMatchObject({ code: 2 });
    await expect(read.startLine()).rejects.toMatchObject({ code: 2 });
  });

  it('reads the store again on each call of each reader', async () => {
    await clean.seed([record]);
    const read = readers(clean);
    const findOne = jest.spyOn(clean.model.collection, 'findOne');
    const calls: Array<[string, () => Promise<unknown>]> = [
      ['notify', read.notifyVars],
      ['window', read.window],
      ['switch', read.bonusSwitch],
      ['start line', read.startLine],
    ];
    const counts: Record<string, number> = {};
    for (const [label, call] of calls) {
      const before = findOne.mock.calls.length;
      await call();
      await call();
      counts[label] = findOne.mock.calls.length - before;
    }

    expect(counts).toEqual({
      notify: 2,
      window: 2,
      switch: 2,
      'start line': 2,
    });
  });
});

describe('QuestTaskEngineModule TransactionPort & QuestTaskTransactionPort DI (#8973)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
    if (previousPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = previousPostgresUrl;
  });

  it('registers TRANSACTION_PORT_PROVIDER and injects PostgresTransactionAdapter into QuestConversionLifecycleService and AccountRegistrationService under DATA_STORE=postgres', async () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as Provider[];
    expect(providers).toContain(TRANSACTION_PORT_PROVIDER);

    const txProvider = findFactoryProvider(providers, TransactionPort)!;
    const readinessProvider = findFactoryProvider(
      providers,
      QuestTaskTransactionPort,
    )!;
    expect(txProvider).toBeDefined();
    expect(readinessProvider).toBeDefined();

    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildRef = (store: 'postgres' | 'mongo') => {
      if (store === 'postgres') {
        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      } else {
        delete process.env.DATA_STORE;
      }
      return Test.createTestingModule({
        providers: [
          {
            provide: POSTGRES_POOL,
            useValue: store === 'postgres' ? fakePool : null,
          },
          { provide: getConnectionToken(), useValue: {} },
          { provide: ConversionLifecyclePort, useValue: {} },
          { provide: AccountRegistrationPort, useValue: {} },
          { provide: QuestRevisionFenceService, useValue: {} },
          { provide: MarketAvailabilityService, useValue: {} },
          MongoQuestTaskTransactionAdapter,
          readinessProvider,
          txProvider,
          QuestTaskTransactionService,
          QuestConversionLifecycleService,
          AccountRegistrationService,
        ],
      }).compile();
    };

    const pgRef = await buildRef('postgres');
    try {
      const lifecycle = pgRef.get(
        QuestConversionLifecycleService,
      ) as unknown as {
        txPort?: unknown;
      };
      const registration = pgRef.get(AccountRegistrationService) as unknown as {
        txPort?: unknown;
      };
      const readiness = pgRef.get(QuestTaskTransactionService) as unknown as {
        readinessPort?: unknown;
      };
      expect(lifecycle.txPort).toBeInstanceOf(PostgresTransactionAdapter);
      expect(registration.txPort).toBeInstanceOf(PostgresTransactionAdapter);
      expect(readiness.readinessPort).toBeInstanceOf(
        PostgresQuestTaskTransactionAdapter,
      );
    } finally {
      await pgRef.close();
    }

    const mongoRef = await buildRef('mongo');
    try {
      const lifecycle = mongoRef.get(
        QuestConversionLifecycleService,
      ) as unknown as { txPort?: unknown };
      const registration = mongoRef.get(
        AccountRegistrationService,
      ) as unknown as { txPort?: unknown };
      const readiness = mongoRef.get(
        QuestTaskTransactionService,
      ) as unknown as { readinessPort?: unknown };
      expect(lifecycle.txPort).toBeInstanceOf(MongoTransactionAdapter);
      expect(registration.txPort).toBeInstanceOf(MongoTransactionAdapter);
      expect(readiness.readinessPort).toBeInstanceOf(
        MongoQuestTaskTransactionAdapter,
      );
    } finally {
      await mongoRef.close();
    }
  });
});

// #8973: on 8 Dec the module lost its TransactionPort provider. Nest resolved
// the optional port to undefined and the API still booted, so every postback
// save, and very likely every sign-up, answered 503 until #8977 restored the
// provider. The two services now check at boot, so the same mistake fails the
// deploy.
describe('Quest lifecycle and registration refuse to boot without transaction support (#8973)', () => {
  const previousDataStore = process.env.DATA_STORE;

  afterEach(() => {
    if (previousDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = previousDataStore;
  });

  const services: Array<[string, Type<unknown>]> = [
    ['QuestConversionLifecycleService', QuestConversionLifecycleService],
    ['AccountRegistrationService', AccountRegistrationService],
  ];

  // The services' other dependencies are stand-ins: only the transaction
  // wiring is under test. DATA_STORE is unset, so the module's own
  // TransactionPort provider builds the Mongo adapter.
  const standIns: Provider[] = [
    { provide: getConnectionToken(), useValue: {} },
    { provide: ConversionLifecyclePort, useValue: {} },
    { provide: AccountRegistrationPort, useValue: {} },
    { provide: QuestTaskTransactionService, useValue: {} },
    { provide: QuestRevisionFenceService, useValue: {} },
    { provide: MarketAvailabilityService, useValue: {} },
  ];

  const moduleTransactionPort = (): Provider => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      QuestTaskEngineModule,
    ) as Provider[];
    return findFactoryProvider(providers, TransactionPort)!;
  };

  it.each(services)(
    '%s: the boot fails with a clear error when no TransactionPort is provided',
    async (name, service) => {
      delete process.env.DATA_STORE;
      const moduleRef = await Test.createTestingModule({
        providers: [...standIns, service],
      }).compile();

      await expect(moduleRef.init()).rejects.toThrow(
        `${name} cannot start without transaction support`,
      );
    },
  );

  it.each(services)(
    '%s: the boot passes with the TransactionPort provider of QuestTaskEngineModule',
    async (_name, service) => {
      delete process.env.DATA_STORE;
      const moduleRef = await Test.createTestingModule({
        providers: [...standIns, moduleTransactionPort(), service],
      }).compile();
      try {
        await expect(moduleRef.init()).resolves.toBe(moduleRef);
      } finally {
        await moduleRef.close();
      }
    },
  );

  // Specs and scripts build these services by hand on a MongoDB connection,
  // with no TransactionPort. That connection still counts at boot.
  it('a service built by hand on a MongoDB connection still boots without a TransactionPort', async () => {
    const connection = {} as Connection;
    const moduleRef = await Test.createTestingModule({
      providers: [
        {
          provide: QuestConversionLifecycleService,
          useFactory: () =>
            new QuestConversionLifecycleService(
              connection,
              {} as ConversionLifecyclePort,
              {} as QuestTaskTransactionService,
              {} as QuestRevisionFenceService,
            ),
        },
        {
          provide: AccountRegistrationService,
          useFactory: () =>
            new AccountRegistrationService(
              connection,
              undefined,
              {} as AccountRegistrationPort,
              {} as QuestTaskTransactionService,
              {} as QuestRevisionFenceService,
              {} as MarketAvailabilityService,
            ),
        },
      ],
    }).compile();
    try {
      await expect(moduleRef.init()).resolves.toBe(moduleRef);
    } finally {
      await moduleRef.close();
    }
  });
});
