import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FactoryProvider } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Brand } from 'src/brand/schemas/brand.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { PointModule } from './point.module';
import { MongoQuestTaskCatalogAdapter } from './quest-task-catalog.mongo.adapter';
import { QuestTaskCatalogPort } from './quest-task-catalog.port';
import { QuestTaskCatalogPostgresAdapter } from './quest-task-catalog.postgres.adapter';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { MongoQuestTaskInsightsAdapter } from './quest-task-insights.mongo.adapter';
import { QuestTaskInsightsPort } from './quest-task-insights.port';
import { QuestTaskInsightsPostgresAdapter } from './quest-task-insights.postgres.adapter';
import { QuestTaskInsightsService } from './quest-task-insights.service';
import { Quest } from './schemas/quest.schema';
import { QuestTaskActivity } from './schemas/quest-task-activity.schema';

function injections(target: object): Array<{ index: number; param: unknown }> {
  return (
    Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []
  ).toSorted(
    (left: { index: number }, right: { index: number }) =>
      left.index - right.index,
  );
}

describe('quest catalogue and insights port wiring', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it.each([
    {
      name: 'catalogue',
      service: QuestTaskCatalogService,
      port: QuestTaskCatalogPort,
      adapter: MongoQuestTaskCatalogAdapter,
      pgAdapter: QuestTaskCatalogPostgresAdapter,
      models: [Quest, Offer, Brand],
      optionalModels: [2],
      file: 'point/quest-task-catalog.service.ts',
    },
    {
      name: 'insights',
      service: QuestTaskInsightsService,
      port: QuestTaskInsightsPort,
      adapter: MongoQuestTaskInsightsAdapter,
      pgAdapter: QuestTaskInsightsPostgresAdapter,
      models: [QuestTaskActivity, Quest],
      optionalModels: [],
      file: 'point/quest-task-insights.service.ts',
    },
  ])(
    'wires the $name service and store-switched adapter in PointModule',
    ({ service, port, adapter, pgAdapter, models, optionalModels, file }) => {
      const imports = Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        PointModule,
      ) as unknown[];
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        PointModule,
      ) as unknown[];
      expect(imports).toContain(DataAccessModule);
      expect(providers).toContain(service);
      expect(providers).toContain(adapter);
      const factory = providers.find(
        (entry): entry is FactoryProvider =>
          typeof entry === 'object' &&
          entry !== null &&
          'provide' in entry &&
          entry.provide === port &&
          'useFactory' in entry,
      );
      expect(factory).toBeDefined();
      expect(factory!.inject).toEqual([
        { token: POSTGRES_POOL, optional: true },
        adapter,
      ]);

      delete process.env.DATA_STORE;
      const mongoInstance = Object.create(adapter.prototype);
      expect(factory!.useFactory(undefined, mongoInstance)).toBe(mongoInstance);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
      expect(() => factory!.useFactory(undefined, mongoInstance)).toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
      expect(
        factory!.useFactory({ query: jest.fn() }, mongoInstance),
      ).toBeInstanceOf(pgAdapter);

      const params = Reflect.getMetadata(
        PARAMTYPES_METADATA,
        service,
      ) as unknown[];
      const portIndex = params.indexOf(port);
      expect(portIndex).toBeGreaterThanOrEqual(0);
      expect(
        Reflect.getMetadata(OPTIONAL_DEPS_METADATA, service) ?? [],
      ).not.toContain(portIndex);
      expect(injections(service)).toEqual([]);
      expect(injections(adapter).map(({ param }) => param)).toEqual(
        models.map(({ name }) => getModelToken(name)),
      );
      expect(
        Reflect.getMetadata(OPTIONAL_DEPS_METADATA, adapter) ?? [],
      ).toEqual(optionalModels);

      const lint = readFileSync(
        join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
        'utf8',
      );
      const list =
        /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
          lint,
        )?.[1] ?? '';
      const entries = [
        ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
      ].map((match) => match[1]);
      expect(entries).toContain(file);
      expect(entries).not.toContain('point');
    },
  );
});
