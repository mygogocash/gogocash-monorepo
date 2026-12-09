import type { FactoryProvider, Provider } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { PointModule } from './point.module';
import { MongoQuestBrandPopularityAdapter } from './quest-brand-popularity.mongo.adapter';
import { QuestBrandPopularityPort } from './quest-brand-popularity.port';
import { QuestBrandPopularityPostgresAdapter } from './quest-brand-popularity.postgres.adapter';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { MongoQuestTaskActivityAdapter } from './quest-task-activity.mongo.adapter';
import { QuestTaskActivityPort } from './quest-task-activity.port';
import { QuestTaskActivityPostgresAdapter } from './quest-task-activity.postgres.adapter';
import { QUEST_TASK_CATALOG_PORT_PROVIDER } from './quest-task-catalog.mongo.adapter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { QuestTaskInsightsService } from './quest-task-insights.service';
import { QuestTaskActivity } from './schemas/quest-task-activity.schema';
import { Quest } from './schemas/quest.schema';

/**
 * #6403 Part 2a. The catalogue takes the brand ranking port @Optional(), so a
 * PointModule that stopped providing it would still boot and silently show
 * the legacy brands in the store's order. These tests read the providers from
 * PointModule itself, so a dropped provider, a provider pointed at another
 * class, or an adapter that stops injecting its model fails here, in CI.
 */
const pointProviders = (): Provider[] =>
  (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PointModule) as
    Provider[] | undefined) ?? [];

function providerOf(token: unknown): Provider | undefined {
  return pointProviders().find(
    (provider) =>
      typeof provider === 'object' &&
      provider !== null &&
      'provide' in provider &&
      provider.provide === token,
  );
}

const registeredModelTokens = (): unknown[] =>
  (
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, PointModule) as
      Array<{ providers?: Array<{ provide?: unknown }> }> | undefined) ?? []
  ).flatMap((entry) =>
    (entry?.providers ?? []).map((provider) => provider?.provide),
  );

const injectedTokens = (target: object): unknown[] =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      param?: unknown;
    }>
  ).map((entry) => entry.param);

describe('quest task aggregation ports wiring (#6403 Part 2a)', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('PointModule imports DataAccessModule and provides the store-switched brand ranking port', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      PointModule,
    ) as unknown[];
    expect(imports).toContain(DataAccessModule);
    expect(pointProviders()).toContain(MongoQuestBrandPopularityAdapter);
    const factory = providerOf(QuestBrandPopularityPort) as FactoryProvider;
    expect(factory).toBeDefined();
    expect(factory.inject).toEqual([
      { token: POSTGRES_POOL, optional: true },
      MongoQuestBrandPopularityAdapter,
    ]);

    delete process.env.DATA_STORE;
    const mongoAdapter = Object.create(
      MongoQuestBrandPopularityAdapter.prototype,
    );
    expect(factory.useFactory(undefined, mongoAdapter)).toBe(mongoAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    expect(() => factory.useFactory(undefined, mongoAdapter)).toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
    expect(
      factory.useFactory({ query: jest.fn() }, mongoAdapter),
    ).toBeInstanceOf(QuestBrandPopularityPostgresAdapter);
  });

  it('PointModule provides the store-switched task activity port', () => {
    expect(pointProviders()).toContain(MongoQuestTaskActivityAdapter);
    const factory = providerOf(QuestTaskActivityPort) as FactoryProvider;
    expect(factory).toBeDefined();
    expect(factory.inject).toEqual([
      { token: POSTGRES_POOL, optional: true },
      MongoQuestTaskActivityAdapter,
    ]);

    delete process.env.DATA_STORE;
    const mongoAdapter = Object.create(MongoQuestTaskActivityAdapter.prototype);
    expect(factory.useFactory(undefined, mongoAdapter)).toBe(mongoAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    expect(() => factory.useFactory(undefined, mongoAdapter)).toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
    expect(
      factory.useFactory({ query: jest.fn() }, mongoAdapter),
    ).toBeInstanceOf(QuestTaskActivityPostgresAdapter);
  });

  it('PointModule registers the two models the adapters read', () => {
    expect(registeredModelTokens()).toEqual(
      expect.arrayContaining([
        getModelToken(Conversion.name),
        getModelToken(QuestTaskActivity.name),
      ]),
    );
  });

  it('each adapter injects the model of the collection it reads', () => {
    expect(injectedTokens(MongoQuestBrandPopularityAdapter)).toEqual([
      getModelToken(Conversion.name),
    ]);
    expect(injectedTokens(MongoQuestTaskActivityAdapter)).toEqual([
      getModelToken(QuestTaskActivity.name),
    ]);
  });

  it('the catalogue takes the ranking port, optional, and no Conversion model', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestTaskCatalogService,
    ) as unknown[];
    const index = params.indexOf(QuestBrandPopularityPort);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, QuestTaskCatalogService),
    ).toContain(index);
    expect(injectedTokens(QuestTaskCatalogService)).not.toContain(
      getModelToken(Conversion.name),
    );
  });

  it('the insights read takes the activity port, required', () => {
    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestTaskInsightsService,
    ) as unknown[];
    const index = params.indexOf(QuestTaskActivityPort);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, QuestTaskInsightsService) ??
        []) as number[],
    ).not.toContain(index);
  });

  it("a module built with PointModule's ranking provider ranks through the Conversion model", async () => {
    const conversionModel = {
      aggregate: jest.fn().mockReturnValue({
        exec: async () => [{ _id: 2, conversions: 5 }],
      }),
    };
    const module = await Test.createTestingModule({
      providers: [
        QuestTaskCatalogService,
        QUEST_TASK_CATALOG_PORT_PROVIDER,
        QuestEconomicMutationPolicy,
        { provide: QuestRevisionPreflightService, useValue: {} },
        { provide: getModelToken(Quest.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        MongoQuestBrandPopularityAdapter,
        providerOf(QuestBrandPopularityPort)!,
      ],
    }).compile();
    const catalog = module.get(QuestTaskCatalogService) as unknown as {
      merchantPopularityOrder: () => Promise<Map<number, number>>;
    };

    await expect(catalog.merchantPopularityOrder()).resolves.toEqual(
      new Map([[2, 0]]),
    );
    expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
  });
});
