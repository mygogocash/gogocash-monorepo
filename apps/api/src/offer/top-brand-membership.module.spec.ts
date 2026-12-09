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

import { OfferModule } from './offer.module';
import { Offer } from './schemas/offer.schema';
import { TopBrandConfig } from './schemas/top-brand-config.schema';
import {
  MongoTopBrandMembershipAdapter,
  TOP_BRAND_MEMBERSHIP_PORT_PROVIDER,
} from './top-brand-membership.mongo.adapter';
import { TopBrandMembershipPort } from './top-brand-membership.port';
import { PostgresTopBrandMembershipAdapter } from './top-brand-membership.postgres.adapter';

/**
 * #6463 Part 6: the offer module provides `TopBrandMembershipPort` on MongoDB
 * and exports it, for `AdminService` to take once #6402 moves it off the
 * model-first bridge. CI boots no Nest app against a database, so the wiring
 * is pinned here by metadata and by a small compiled module; the recorded
 * route specs compile the real `OfferModule` on a real MongoDB.
 */
describe('TopBrandMembershipPort wiring (#6463 Part 6)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, OfferModule) as unknown[] | undefined) ?? [];

  it('registers TopBrandMembershipPort via createStorePortProvider in OfferModule and switches on DATA_STORE', async () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(providers).toContain(MongoTopBrandMembershipAdapter);
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: TopBrandMembershipPort }),
      ]),
    );
    expect(TOP_BRAND_MEMBERSHIP_PORT_PROVIDER).toEqual({
      provide: TopBrandMembershipPort,
      useClass: MongoTopBrandMembershipAdapter,
    });

    const storeProviders = providers.filter(
      (provider) =>
        provider === MongoTopBrandMembershipAdapter ||
        (typeof provider === 'object' &&
          'provide' in provider &&
          provider.provide === TopBrandMembershipPort),
    );
    const modelProviders = [
      { provide: getModelToken(TopBrandConfig.name), useValue: {} },
      { provide: getModelToken(Offer.name), useValue: {} },
    ];
    const savedStore = process.env.DATA_STORE;
    const savedPgUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [...storeProviders, ...modelProviders],
      }).compile();
      expect(mongoRef.get(TopBrandMembershipPort)).toBeInstanceOf(
        MongoTopBrandMembershipAdapter,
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
      expect(pgRef.get(TopBrandMembershipPort)).toBeInstanceOf(
        PostgresTopBrandMembershipAdapter,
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

  it('exports the port so another module can inject it', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toContain(TopBrandMembershipPort);
  });

  it('registers both models the adapter injects', () => {
    const tokens = metadata(MODULE_METADATA.IMPORTS).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toContain(getModelToken(TopBrandConfig.name));
    expect(tokens).toContain(getModelToken(Offer.name));
  });

  it('resolves the port to the Mongo adapter from the two model tokens, without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        TOP_BRAND_MEMBERSHIP_PORT_PROVIDER,
        { provide: getModelToken(TopBrandConfig.name), useValue: {} },
        { provide: getModelToken(Offer.name), useValue: {} },
      ],
    }).compile();

    try {
      expect(moduleRef.get(TopBrandMembershipPort)).toBeInstanceOf(
        MongoTopBrandMembershipAdapter,
      );
    } finally {
      await moduleRef.close();
    }
  });
});
