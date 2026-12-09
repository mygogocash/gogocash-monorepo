import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';

import { GototrackModule } from './gototrack.module';
import {
  GOTOTRACK_PORT_PROVIDER,
  MongoGototrackAdapter,
} from './gototrack.mongo.adapter';
import { GototrackPort } from './gototrack.port';
import { PostgresGototrackAdapter } from './gototrack.postgres.adapter';
import { GototrackService } from './gototrack.service';
import { GototrackActivationEvent } from './schemas/gototrack-activation-event.schema';
import { GototrackDetectionEvent } from './schemas/gototrack-detection-event.schema';
import { GototrackMerchant } from './schemas/gototrack-merchant.schema';
import { GototrackScreenshotJob } from './schemas/gototrack-screenshot-job.schema';
import { GototrackUserSettings } from './schemas/gototrack-user-settings.schema';

describe('GototrackModule wiring (#6398 Part 6)', () => {
  const imports = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, GototrackModule) as
      unknown[] | undefined) ?? [];

  it('provides the gototrack port and exports the service', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GototrackModule) as
        { provide?: unknown }[] | undefined) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: GototrackPort }),
      ]),
    );
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, GototrackModule),
    ).toEqual(expect.arrayContaining([GototrackService]));
    expect(imports()).toEqual(expect.arrayContaining([DataAccessModule]));
  });

  it('switches GototrackPort between Mongo and Postgres based on DATA_STORE', async () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GototrackModule) as
        Provider[] | undefined) ?? [];
    const storeProviders = providers.filter(
      (provider) =>
        provider === MongoGototrackAdapter ||
        (typeof provider === 'object' &&
          'provide' in provider &&
          provider.provide === GototrackPort),
    );
    const modelProviders = MODEL_NAMES.map((name) => ({
      provide: getModelToken(name),
      useValue: labelledModels()[name],
    }));

    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [...storeProviders, ...modelProviders],
      }).compile();
      expect(mongoRef.get(GototrackPort)).toBeInstanceOf(MongoGototrackAdapter);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
      const fakePool = { query: jest.fn() } as unknown as Pool;
      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ...storeProviders,
          ...modelProviders,
        ],
      }).compile();
      expect(pgRef.get(GototrackPort)).toBeInstanceOf(PostgresGototrackAdapter);

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ...storeProviders,
            ...modelProviders,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });

  it("lists GototrackModule on the data-access layer's lint registry", () => {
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
    expect(entries).toContain('gototrack');
  });

  const MEMBER = '64b000000000000000000001';
  const MODEL_NAMES = [
    GototrackMerchant.name,
    GototrackDetectionEvent.name,
    GototrackActivationEvent.name,
    GototrackScreenshotJob.name,
    GototrackUserSettings.name,
    Offer.name,
  ];

  /**
   * A stand-in model that answers every read with its own name, so an answer
   * names the model that a port method reached.
   */
  function labelledModel(name: string) {
    const query = (answer: unknown) => {
      const chain = {
        select: () => chain,
        sort: () => chain,
        limit: () => chain,
        lean: () => Promise.resolve(answer),
      };
      return chain;
    };
    return {
      find: () => query([{ answeredBy: name }]),
      findOne: () => query({ answeredBy: name }),
    };
  }

  function labelledModels(): Record<string, unknown> {
    return Object.fromEntries(
      MODEL_NAMES.map((name) => [name, labelledModel(name)]),
    );
  }

  async function portBuiltBy(
    models: Record<string, unknown>,
  ): Promise<GototrackPort> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        GOTOTRACK_PORT_PROVIDER,
        ...MODEL_NAMES.map((name) => ({
          provide: getModelToken(name),
          useValue: models[name],
        })),
      ],
    }).compile();
    return moduleRef.get(GototrackPort);
  }

  /** One port method per model, and the model that answered each. */
  async function answers(
    port: GototrackPort,
  ): Promise<Record<string, unknown>> {
    return {
      listEnabledMerchants: await port.listEnabledMerchants(),
      listMemberDetections: await port.listMemberDetections(MEMBER),
      findActivationByUserAndDetection:
        await port.findActivationByUserAndDetection(
          MEMBER,
          new Types.ObjectId().toHexString(),
        ),
      findActiveScreenshotJob: await port.findActiveScreenshotJob(
        new Types.ObjectId(),
        MEMBER,
        new Date(),
      ),
      readUserSettings: await port.readUserSettings(MEMBER),
      readLiveCatalogOffers: await port.readLiveCatalogOffers({}),
    };
  }

  const EACH_MODEL_ANSWERS = {
    listEnabledMerchants: [{ answeredBy: GototrackMerchant.name }],
    listMemberDetections: [{ answeredBy: GototrackDetectionEvent.name }],
    findActivationByUserAndDetection: {
      answeredBy: GototrackActivationEvent.name,
    },
    findActiveScreenshotJob: { answeredBy: GototrackScreenshotJob.name },
    readUserSettings: { answeredBy: GototrackUserSettings.name },
    readLiveCatalogOffers: [{ answeredBy: Offer.name }],
  };

  it('D04 - each @InjectModel token reaches its own model, one port method per model', async () => {
    const port = await portBuiltBy(labelledModels());
    expect(port).toBeInstanceOf(MongoGototrackAdapter);
    expect(await answers(port)).toEqual(EACH_MODEL_ANSWERS);
  });

  it('D04 - a crossed pair of model tokens changes the answers', async () => {
    const models = labelledModels();
    const port = await portBuiltBy({
      ...models,
      [GototrackDetectionEvent.name]: models[GototrackActivationEvent.name],
      [GototrackActivationEvent.name]: models[GototrackDetectionEvent.name],
    });
    expect(await answers(port)).toEqual({
      ...EACH_MODEL_ANSWERS,
      listMemberDetections: [{ answeredBy: GototrackActivationEvent.name }],
      findActivationByUserAndDetection: {
        answeredBy: GototrackDetectionEvent.name,
      },
    });
  });

  it('registers every model the port adapter injects, not the service', () => {
    const tokens = imports()
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);
    for (const model of [
      Offer.name,
      GototrackMerchant.name,
      GototrackDetectionEvent.name,
      GototrackActivationEvent.name,
      GototrackScreenshotJob.name,
      GototrackUserSettings.name,
    ]) {
      expect(tokens).toContain(getModelToken(model));
    }
  });
});
