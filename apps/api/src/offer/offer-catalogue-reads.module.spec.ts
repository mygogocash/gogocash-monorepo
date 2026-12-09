import type { Provider } from '@nestjs/common';
import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Quest } from 'src/point/schemas/quest.schema';

import {
  MongoOfferCatalogueReadAdapter,
  OFFER_CATALOGUE_READ_PORT_PROVIDER,
} from './offer-catalogue-read.mongo.adapter';
import { OfferCatalogueReadPort } from './offer-catalogue-read.port';
import {
  MongoOfferCategoryReadAdapter,
  OFFER_CATEGORY_READ_PORT_PROVIDER,
} from './offer-category-read.mongo.adapter';
import { OfferCategoryReadPort } from './offer-category-read.port';
import { PostgresOfferCategoryReadAdapter } from './offer-category-read.postgres.adapter';
import { OfferModule } from './offer.module';
import { Category } from './schemas/category.schema';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 9: OfferModule provides the two read ports OfferService reads
 * through. CI boots no Nest app against a database, so the wiring is pinned
 * here: a dropped provider would leave the service's port undefined.
 *
 * #6463 Part 18: the catalogue adapter takes three models, in this order:
 * `Offer`, `Quest`, `Deeplink`. A pair of them swapped hands the adapter the
 * wrong collection and still compiles and boots, so the constructor's tokens
 * are compared as written, and the resolve test reads which stub each field
 * of the adapter holds (the lesson of #6770's review, L1).
 */
describe('Offer read ports wiring (#6463 Part 9)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('registers OfferCategoryReadPort via createStorePortProvider and OfferCatalogueReadPort in OfferModule', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(providers).toContain(MongoOfferCategoryReadAdapter);
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: OfferCategoryReadPort }),
      ]),
    );
    expect(providers).toContain(OFFER_CATALOGUE_READ_PORT_PROVIDER);
    expect(OFFER_CATALOGUE_READ_PORT_PROVIDER).toEqual({
      provide: OfferCatalogueReadPort,
      useFactory: expect.any(Function),
      inject: [
        { token: POSTGRES_POOL, optional: true },
        { token: getModelToken(Offer.name), optional: true },
        { token: getModelToken(Quest.name), optional: true },
        { token: getModelToken(Deeplink.name), optional: true },
      ],
    });
  });

  it('switches OfferCategoryReadPort between Mongo and Postgres based on DATA_STORE', async () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    const storeProviders = providers.filter(
      (provider) =>
        provider === MongoOfferCategoryReadAdapter ||
        (typeof provider === 'object' &&
          'provide' in provider &&
          provider.provide === OfferCategoryReadPort),
    );
    const modelProviders = [
      { provide: getModelToken(Category.name), useValue: {} },
    ];
    const savedStore = process.env.DATA_STORE;
    const savedPgUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [...storeProviders, ...modelProviders],
      }).compile();
      expect(mongoRef.get(OfferCategoryReadPort)).toBeInstanceOf(
        MongoOfferCategoryReadAdapter,
      );
      await mongoRef.close();

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@db.example.test:5432/gogocash?sslmode=verify-full',
      ].join('');
      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
      } as unknown as Pool;
      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ...storeProviders,
          ...modelProviders,
        ],
      }).compile();
      expect(pgRef.get(OfferCategoryReadPort)).toBeInstanceOf(
        PostgresOfferCategoryReadAdapter,
      );
      await pgRef.close();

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
      if (savedStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedStore;
      if (savedPgUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPgUrl;
    }
  });

  it('registers the four models the adapters inject', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
    expect(tokens).toContain(getModelToken(Category.name));
    expect(tokens).toContain(getModelToken(Quest.name));
    expect(tokens).toContain(getModelToken(Deeplink.name));
  });

  it('injects the offers, quests and links models into the catalogue adapter in that order, each once', () => {
    const injected = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoOfferCatalogueReadAdapter,
      ) ?? []) as { index: number; param: unknown }[]
    )
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((dep) => dep.param);

    expect(injected).toEqual([
      getModelToken(Offer.name),
      getModelToken(Quest.name),
      getModelToken(Deeplink.name),
    ]);
  });

  it('resolves both ports from the module providers without a database, each catalogue model in its own field', async () => {
    const stubs = {
      offerModel: { stub: 'Offer' },
      questModel: { stub: 'Quest' },
      deeplinkModel: { stub: 'Deeplink' },
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_CATEGORY_READ_PORT_PROVIDER,
        OFFER_CATALOGUE_READ_PORT_PROVIDER,
        { provide: getModelToken(Category.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: stubs.offerModel },
        { provide: getModelToken(Quest.name), useValue: stubs.questModel },
        {
          provide: getModelToken(Deeplink.name),
          useValue: stubs.deeplinkModel,
        },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferCategoryReadPort)).toBeInstanceOf(
        MongoOfferCategoryReadAdapter,
      );
      const catalogue = moduleRef.get(OfferCatalogueReadPort);
      expect(catalogue).toBeInstanceOf(MongoOfferCatalogueReadAdapter);
      const held = catalogue as unknown as Record<string, unknown>;
      for (const [field, stub] of Object.entries(stubs)) {
        expect(held[field]).toBe(stub);
      }
    } finally {
      await moduleRef.close();
    }
  });
});
