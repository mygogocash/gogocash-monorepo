import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { PointModule } from './point.module';
import {
  MongoQuestTaskCatalogAdapter,
  QUEST_TASK_CATALOG_PORT_PROVIDER,
} from './quest-task-catalog.mongo.adapter';
import { QuestTaskCatalogPort } from './quest-task-catalog.port';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import {
  MongoQuestTaskInsightsAdapter,
  QUEST_TASK_INSIGHTS_PORT_PROVIDER,
} from './quest-task-insights.mongo.adapter';
import { QuestTaskInsightsPort } from './quest-task-insights.port';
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
  it.each([
    {
      name: 'catalogue',
      service: QuestTaskCatalogService,
      port: QuestTaskCatalogPort,
      provider: QUEST_TASK_CATALOG_PORT_PROVIDER,
      adapter: MongoQuestTaskCatalogAdapter,
      models: [Quest, Offer, Brand],
      optionalModels: [2],
      file: 'point/quest-task-catalog.service.ts',
    },
    {
      name: 'insights',
      service: QuestTaskInsightsService,
      port: QuestTaskInsightsPort,
      provider: QUEST_TASK_INSIGHTS_PORT_PROVIDER,
      adapter: MongoQuestTaskInsightsAdapter,
      models: [QuestTaskActivity, Quest],
      optionalModels: [],
      file: 'point/quest-task-insights.service.ts',
    },
  ])(
    'wires the $name service and adapter in PointModule',
    ({ service, port, provider, adapter, models, optionalModels, file }) => {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        PointModule,
      );
      expect(providers).toContain(service);
      expect(providers).toContain(provider);
      expect(provider).toMatchObject({ provide: port, useClass: adapter });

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
