import type { Provider } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { Offer } from 'src/offer/schemas/offer.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { PointModule } from './point.module';
import { MongoQuestBrandPopularityAdapter } from './quest-brand-popularity.mongo.adapter';
import { QuestBrandPopularityPort } from './quest-brand-popularity.port';
import { QuestEconomicMutationPolicy } from './quest-economic-mutation-policy.service';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { MongoQuestTaskActivityAdapter } from './quest-task-activity.mongo.adapter';
import { QuestTaskActivityPort } from './quest-task-activity.port';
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
  it('PointModule provides the brand ranking port with the MongoDB adapter', () => {
    expect(providerOf(QuestBrandPopularityPort)).toEqual({
      provide: QuestBrandPopularityPort,
      useClass: MongoQuestBrandPopularityAdapter,
    });
  });

  it('PointModule provides the task activity port with the MongoDB adapter', () => {
    expect(providerOf(QuestTaskActivityPort)).toEqual({
      provide: QuestTaskActivityPort,
      useClass: MongoQuestTaskActivityAdapter,
    });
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
