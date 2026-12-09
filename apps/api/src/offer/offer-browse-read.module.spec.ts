import type { Provider } from '@nestjs/common';
import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  MongoOfferBrowseReadAdapter,
  OFFER_BROWSE_READ_PORT_PROVIDER,
} from './offer-browse-read.mongo.adapter';
import { OfferBrowseReadPort } from './offer-browse-read.port';
import { PostgresOfferBrowseReadAdapter } from './offer-browse-read.postgres.adapter';
import { OfferModule } from './offer.module';
import { Offer } from './schemas/offer.schema';

/**
 * #6463 Part 10: OfferModule provides the browse read port OfferService reads
 * through. CI boots no Nest app against a database, so the wiring is pinned
 * here: a dropped provider would leave the service's port undefined.
 */
describe('Offer browse read port wiring (#6463 Part 10)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('registers OfferBrowseReadPort via createStorePortProvider in OfferModule', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(providers).toContain(MongoOfferBrowseReadAdapter);
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: OfferBrowseReadPort }),
      ]),
    );
  });

  it('switches OfferBrowseReadPort between Mongo and Postgres based on DATA_STORE', async () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    const storeProviders = providers.filter(
      (provider) =>
        provider === MongoOfferBrowseReadAdapter ||
        (typeof provider === 'object' &&
          'provide' in provider &&
          provider.provide === OfferBrowseReadPort),
    );
    const modelProviders = [
      { provide: getModelToken(Offer.name), useValue: {} },
    ];
    const savedStore = process.env.DATA_STORE;
    const savedPgUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [...storeProviders, ...modelProviders],
      }).compile();
      expect(mongoRef.get(OfferBrowseReadPort)).toBeInstanceOf(
        MongoOfferBrowseReadAdapter,
      );
      await mongoRef.close();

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
      expect(pgRef.get(OfferBrowseReadPort)).toBeInstanceOf(
        PostgresOfferBrowseReadAdapter,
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

  it('registers the model the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(Offer.name));
  });

  it('resolves the port from the module provider without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        OFFER_BROWSE_READ_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(OfferBrowseReadPort)).toBeInstanceOf(
        MongoOfferBrowseReadAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
