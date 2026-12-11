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
import { Offer } from 'src/offer/schemas/offer.schema';
import { PartnerRegistryService } from 'src/partner/partner-registry.service';
import { PointModule } from './point.module';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { QuestRevisionService } from './quest-revision.service';
import { QuestTaskCatalogService } from './quest-task-catalog.service';
import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import { QuestRevisionPort } from './quest-revision.port';
import { QuestRevisionPostgresAdapter } from './quest-revision.postgres.adapter';
import { fixtureId } from './quest-task-catalog.port.contract';
import { Quest } from './schemas/quest.schema';

function injections(target: object): Array<{ index: number; param: unknown }> {
  return [
    ...(Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []),
  ].sort(
    (left: { index: number }, right: { index: number }) =>
      left.index - right.index,
  );
}

/** A query stand-in that counts the sends of its `then`. */
function deferredQuery(answer: unknown) {
  const query = {
    sends: 0,
    then(onFulfilled: (value: unknown) => unknown) {
      query.sends += 1;
      return Promise.resolve(answer).then(onFulfilled);
    },
  };
  return query;
}

const window = {
  start: new Date('2099-08-01T00:00:00.000Z'),
  end: new Date('2099-08-31T23:59:59.999Z'),
};

describe('quest revision port wiring (#6403 Part 13b-1)', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPostgresUrl;
  });

  it('wires the preflight and its store-switched adapter in PointModule and lists the preflight', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      PointModule,
    ) as unknown[];
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PointModule,
    ) as unknown[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(QuestRevisionPreflightService);
    expect(providers).toContain(MongoQuestRevisionAdapter);
    const factory = providers.find(
      (entry): entry is FactoryProvider =>
        typeof entry === 'object' &&
        entry !== null &&
        'provide' in entry &&
        entry.provide === QuestRevisionPort &&
        'useFactory' in entry,
    );
    expect(factory).toBeDefined();
    expect(factory!.inject).toEqual([
      { token: POSTGRES_POOL, optional: true },
      MongoQuestRevisionAdapter,
    ]);

    delete process.env.DATA_STORE;
    const mongoAdapter = Object.create(MongoQuestRevisionAdapter.prototype);
    expect(factory!.useFactory(undefined, mongoAdapter)).toBe(mongoAdapter);

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    expect(() => factory!.useFactory(undefined, mongoAdapter)).toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
    expect(
      factory!.useFactory({ query: jest.fn() }, mongoAdapter),
    ).toBeInstanceOf(QuestRevisionPostgresAdapter);

    // The port is a required argument, first, and no model is injected.
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, QuestRevisionPreflightService),
    ).toEqual([QuestRevisionPort, PartnerRegistryService]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        QuestRevisionPreflightService,
      ) ?? [],
    ).toEqual([]);
    expect(injections(QuestRevisionPreflightService)).toEqual([]);
    expect(
      injections(MongoQuestRevisionAdapter).map(({ param }) => param),
    ).toEqual([getModelToken(Quest.name), getModelToken(Offer.name)]);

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
    expect(entries).toContain('point/quest-revision-preflight.service.ts');
    expect(entries).not.toContain('point');
  });

  describe('the two quest reads are built at once and sent when awaited', () => {
    it.each([
      [
        'sourceAtRevisions',
        (port: MongoQuestRevisionAdapter) =>
          port.sourceAtRevisions(fixtureId(1), 2, 3),
      ],
      [
        'publishedQuestOverlapping',
        (port: MongoQuestRevisionAdapter) =>
          port.publishedQuestOverlapping('ggq', window, fixtureId(2)),
      ],
    ])('%s sends its query once, on the first await', async (_name, read) => {
      const query = deferredQuery({ _id: fixtureId(1) });
      const exists = jest.fn(() => query);
      const port = new MongoQuestRevisionAdapter(
        { exists } as never,
        {} as never,
      );

      const answer = read(port);
      expect(exists).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(query.sends).toBe(0);

      await expect(answer).resolves.toBe(true);
      await expect(answer).resolves.toBe(true);
      expect(query.sends).toBe(1);
    });

    it.each([
      [
        'sourceAtRevisions',
        (port: MongoQuestRevisionAdapter) =>
          port.sourceAtRevisions(fixtureId(1), 0, 0),
      ],
      [
        'publishedQuestOverlapping',
        (port: MongoQuestRevisionAdapter) =>
          port.publishedQuestOverlapping('ggq', window, null),
      ],
    ])('%s throws at once when its query cannot be built', (_name, read) => {
      const port = new MongoQuestRevisionAdapter(
        {
          exists: () => {
            throw new Error('cast refused');
          },
        } as never,
        {} as never,
      );
      expect(() => read(port)).toThrow('cast refused');
    });

    it('answers false for a stored null and true for a found row, as the preflight read them', async () => {
      const port = (answer: unknown) =>
        new MongoQuestRevisionAdapter(
          { exists: () => deferredQuery(answer) } as never,
          {} as never,
        );
      await expect(
        port(null).sourceAtRevisions(fixtureId(1), 2, 3),
      ).resolves.toBe(false);
      await expect(
        port({ _id: fixtureId(3) }).publishedQuestOverlapping(
          'ggq',
          window,
          null,
        ),
      ).resolves.toBe(true);
    });
  });
});

describe('quest revision port wiring (#6403 Part 13b-2)', () => {
  it('wires the revision service on the port in PointModule, injects no model and lists the service', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      PointModule,
    ) as unknown[];
    expect(providers).toContain(QuestRevisionService);
    expect(providers).toContain(MongoQuestRevisionAdapter);

    // The port is a required argument, first, and no model is injected.
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, QuestRevisionService),
    ).toEqual([
      QuestRevisionPort,
      QuestTaskCatalogService,
      QuestRevisionPreflightService,
    ]);
    expect(
      Reflect.getMetadata(OPTIONAL_DEPS_METADATA, QuestRevisionService) ?? [],
    ).toEqual([]);
    expect(injections(QuestRevisionService)).toEqual([]);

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
    expect(entries).toContain('point/quest-revision.service.ts');
    expect(entries).toContain('point/quest-revision-preflight.service.ts');
  });

  it('sends the draft insert and the publication as the revision service sent them', async () => {
    const lean = jest.fn().mockResolvedValue(null);
    const findOneAndUpdate = jest.fn(() => ({ lean }));
    const port = new MongoQuestRevisionAdapter(
      { findOneAndUpdate } as never,
      {} as never,
    );
    const draft = {
      _id: fixtureId(1),
      revision_request_key: 'quest-revision:key',
      revision_number: 2,
    };
    await port.insertRevisionDraft(draft);
    expect(findOneAndUpdate).toHaveBeenLastCalledWith(
      { _id: draft._id, revision_request_key: 'quest-revision:key' },
      { $setOnInsert: draft },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );

    const now = new Date('2099-07-15T00:00:00.000Z');
    await port.publishDraft(
      fixtureId(2),
      {
        campaignRevision: 4,
        configRevision: 5,
        sourceCampaignRevision: 2,
        sourceConfigRevision: 3,
        startsAfter: now,
      },
      {
        publishedAt: now,
        publishedBy: 'actor',
        requestKey: 'quest-publish:key',
        payloadHash: 'hash',
      },
    );
    expect(findOneAndUpdate).toHaveBeenLastCalledWith(
      {
        _id: { $eq: fixtureId(2) },
        publication_status: 'draft',
        campaign_revision: { $eq: 4 },
        config_revision: { $eq: 5 },
        revision_source_campaign_revision: { $eq: 2 },
        revision_source_config_revision: { $eq: 3 },
        start_date: { $gt: now },
      },
      {
        $set: {
          publication_status: 'published',
          published_at: now,
          published_by: 'actor',
          publish_request_key: 'quest-publish:key',
          publish_payload_hash: 'hash',
          status: 'scheduled',
        },
      },
      { returnDocument: 'after' },
    );
    expect(lean).toHaveBeenCalledTimes(2);
  });

  it('answers a non-duplicate store error as the store gave it', async () => {
    const refusal = Object.assign(new Error('refused'), { code: 11001 });
    const port = new MongoQuestRevisionAdapter(
      {
        findOneAndUpdate: () => ({ lean: () => Promise.reject(refusal) }),
      } as never,
      {} as never,
    );
    await expect(
      port.insertRevisionDraft({
        _id: fixtureId(1),
        revision_request_key: 'quest-revision:key',
      }),
    ).rejects.toBe(refusal);
    await expect(
      port.publishDraft(
        fixtureId(1),
        {
          campaignRevision: 0,
          configRevision: 0,
          sourceCampaignRevision: 0,
          sourceConfigRevision: 0,
          startsAfter: new Date(0),
        },
        {
          publishedAt: new Date(0),
          publishedBy: 'actor',
          requestKey: 'k',
          payloadHash: 'h',
        },
      ),
    ).rejects.toBe(refusal);
  });
});
