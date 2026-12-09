import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type FactoryProvider } from '@nestjs/common';
import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { PointModule } from './point.module';
import { PointService } from './point.service';
import { QuestAutoCloseCron } from './quest-auto-close.cron';
import { MongoQuestAutoCloseAdapter } from './quest-auto-close.mongo.adapter';
import { QuestAutoClosePort } from './quest-auto-close.port';
import { QuestAutoClosePostgresAdapter } from './quest-auto-close.postgres.adapter';
import { fixtureId } from './quest-task-catalog.port.contract';
import { Quest } from './schemas/quest.schema';
import { fakeQuestCatalogInsightsStore } from './testing/quest-catalog-insights.fake';

function injections(target: object): Array<{ index: number; param: unknown }> {
  return (
    Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []
  ).toSorted(
    (left: { index: number }, right: { index: number }) =>
      left.index - right.index,
  );
}

describe('quest auto-close port wiring (#6403 Part 13a-2)', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('wires the cron and its store-switched adapter in PointModule and lists the cron', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      PointModule,
    ) as unknown[];
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PointModule,
    ) as unknown[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(QuestAutoCloseCron);
    expect(providers).toContain(MongoQuestAutoCloseAdapter);
    const factory = providers.find(
      (entry): entry is FactoryProvider =>
        typeof entry === 'object' &&
        entry !== null &&
        'provide' in entry &&
        entry.provide === QuestAutoClosePort &&
        'useFactory' in entry,
    );
    expect(factory).toBeDefined();

    delete process.env.DATA_STORE;
    const mongoAdapter = new MongoQuestAutoCloseAdapter({} as never);
    expect(factory!.useFactory(undefined, mongoAdapter)).toBe(mongoAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    expect(() => factory!.useFactory(undefined, mongoAdapter)).toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
    expect(
      factory!.useFactory({ query: jest.fn() }, mongoAdapter),
    ).toBeInstanceOf(QuestAutoClosePostgresAdapter);
    expect(factory!.inject).toEqual([
      { token: POSTGRES_POOL, optional: true },
      MongoQuestAutoCloseAdapter,
    ]);

    const params = Reflect.getMetadata(
      PARAMTYPES_METADATA,
      QuestAutoCloseCron,
    ) as unknown[];
    expect(params).toEqual([QuestAutoClosePort, PointService]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, QuestAutoCloseCron) ?? [],
    ).toEqual([]);
    expect(injections(QuestAutoCloseCron)).toEqual([]);
    expect(
      injections(MongoQuestAutoCloseAdapter).map(({ param }) => param),
    ).toEqual([getModelToken(Quest.name)]);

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
    expect(entries).toContain('point/quest-auto-close.cron.ts');
    expect(entries).not.toContain('point');
  });

  describe('the sweep through the adapter', () => {
    const store = fakeQuestCatalogInsightsStore();
    afterAll(async () => store.close());
    beforeEach(async () => store.reset());

    const now = new Date('2026-11-25T05:00:00.000Z');
    const ended = {
      start_date: new Date('2026-09-30T17:00:00.000Z'),
      end_date: new Date('2026-10-31T16:59:00.000Z'),
    };

    it('closes the legacy and the revised quest past their end, each on its own revision, and repeats the same outcome on the next sweep', async () => {
      await store.seed({
        quests: [
          // Legacy: no campaign_revision, fenced on 0.
          { _id: fixtureId(51), status: 'open', ...ended },
          // Revised: fenced on its stored revision.
          {
            _id: fixtureId(52),
            status: 'open',
            ...ended,
            campaign_revision: 4,
            name: 'Field outside candidate projection',
          },
          // The decoy: past its end too, but already stored closed.
          { _id: fixtureId(53), status: 'close', ...ended },
          // Still inside its window.
          {
            _id: fixtureId(54),
            status: 'open',
            start_date: ended.start_date,
            end_date: new Date('2026-12-31T16:59:00.000Z'),
          },
        ],
      });
      const closeQuest = jest.fn().mockResolvedValue(undefined);
      const cron = new QuestAutoCloseCron(
        new MongoQuestAutoCloseAdapter(store.models.quest),
        { closeQuest } as never,
      );
      const closes = () =>
        closeQuest.mock.calls
          .map(([input]) => input)
          .sort((left, right) => left.quest_id.localeCompare(right.quest_id));
      const expected = [
        {
          quest_id: fixtureId(51).toHexString(),
          expected_campaign_revision: 0,
          status: 'close',
        },
        {
          quest_id: fixtureId(52).toHexString(),
          expected_campaign_revision: 4,
          status: 'close',
        },
      ];

      await expect(cron.sweep(now)).resolves.toEqual({ closed: 2, refused: 0 });
      expect(closes()).toStrictEqual(expected);

      // The stand-in writes nothing, so the next sweep sees the same rows.
      closeQuest.mockClear();
      await expect(cron.sweep(now)).resolves.toEqual({ closed: 2, refused: 0 });
      expect(closes()).toStrictEqual(expected);
    });
  });
});
