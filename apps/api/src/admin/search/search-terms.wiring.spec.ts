import type { FactoryProvider, Provider } from '@nestjs/common';
import { SELF_DECLARED_DEPS_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { AdminModule } from '../admin.module';
import { AdminActivityService } from '../activity/admin-activity.service';
import { MongoDiscoverSectionAdapter } from '../discover/discover-section.mongo.adapter';
import { DiscoverSectionPort } from '../discover/discover-section.port';
import { PostgresDiscoverSectionAdapter } from '../discover/discover-section.postgres.adapter';
import { DiscoverSection } from '../discover/schemas/discover-section.schema';
import { TrackingTestOrder } from '../tracking-test-orders/schemas/tracking-test-order.schema';
import { TrackingTestOrdersModule } from '../tracking-test-orders/tracking-test-orders.module';
import { MongoTrackingTestOrdersAdapter } from '../tracking-test-orders/tracking-test-orders.mongo.adapter';
import { TrackingTestOrdersPort } from '../tracking-test-orders/tracking-test-orders.port';
import { PostgresTrackingTestOrdersAdapter } from '../tracking-test-orders/tracking-test-orders.postgres.adapter';
import { TrackingTestOrdersService } from '../tracking-test-orders/tracking-test-orders.service';
import { SearchBlacklist } from './schemas/blacklist.schema';
import { FeaturedSearchTerm } from './schemas/featured-term.schema';
import { SearchRulesPort } from './search-rules.port';
import { MongoSearchTermsAdapter } from './search-terms.mongo.adapter';
import { SearchTermsPort } from './search-terms.port';
import { PostgresSearchTermsAdapter } from './search-terms.postgres.adapter';
import { SearchService } from './search.service';
import { FakeTermsStore } from './testing/fake-search-terms-store';

function findFactoryProvider<T>(
  providers: Provider[],
  token: abstract new (...args: never[]) => T,
): FactoryProvider<T> {
  const found = providers.find(
    (entry): entry is FactoryProvider<T> =>
      typeof entry === 'object' &&
      entry !== null &&
      'provide' in entry &&
      entry.provide === token &&
      'useFactory' in entry,
  );
  if (!found) {
    throw new Error(`missing factory provider for ${token.name}`);
  }
  return found;
}

const VALID_POSTGRES_URL = [
  'postgresql://test_user',
  ':test_password',
  '@db.example.test:5432/gogocash?sslmode=verify-full',
].join('');

/**
 * #6402 Part 25a: the search terms port is wired as production wires it.
 * `AdminModule` lists the provider, the service takes the port first and no
 * longer injects the featured term or blacklist model, and the adapter gets
 * the model of its own token: each token has its own stand-in, which logs its
 * own model's name, so a crossed `@InjectModel` sends a call to the other
 * model and fails here.
 */
async function wired() {
  const adminProviders = Reflect.getMetadata(
    'providers',
    AdminModule,
  ) as Provider[];
  const store = new FakeTermsStore();
  const moduleRef = await Test.createTestingModule({
    providers: [
      { provide: POSTGRES_POOL, useValue: null },
      MongoSearchTermsAdapter,
      findFactoryProvider(adminProviders, SearchTermsPort),
      {
        provide: getModelToken(FeaturedSearchTerm.name),
        useValue: store.featuredModel,
      },
      {
        provide: getModelToken(SearchBlacklist.name),
        useValue: store.blacklistModel,
      },
    ],
  }).compile();
  return { port: moduleRef.get(SearchTermsPort), store };
}

const ID = '6425c3000000000000000001';

describe("the search terms port's wiring (#6402 Part 25a)", () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('wires AdminModule and TrackingTestOrdersModule with DataAccessModule and store-switching providers', () => {
    const adminImports = Reflect.getMetadata(
      'imports',
      AdminModule,
    ) as unknown[];
    const adminProviders = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as Provider[];
    expect(adminImports).toContain(DataAccessModule);
    expect(adminProviders).toContain(SearchService);
    expect(adminProviders).toContain(MongoSearchTermsAdapter);
    expect(findFactoryProvider(adminProviders, SearchTermsPort)).toBeDefined();
    expect(adminProviders).toContain(MongoDiscoverSectionAdapter);
    expect(
      findFactoryProvider(adminProviders, DiscoverSectionPort),
    ).toBeDefined();

    const ttoImports = Reflect.getMetadata(
      'imports',
      TrackingTestOrdersModule,
    ) as unknown[];
    const ttoProviders = Reflect.getMetadata(
      'providers',
      TrackingTestOrdersModule,
    ) as Provider[];
    expect(ttoImports).toContain(DataAccessModule);
    expect(ttoProviders).toContain(TrackingTestOrdersService);
    expect(ttoProviders).toContain(MongoTrackingTestOrdersAdapter);
    expect(
      findFactoryProvider(ttoProviders, TrackingTestOrdersPort),
    ).toBeDefined();
  });

  it('switches SearchTermsPort, DiscoverSectionPort, and TrackingTestOrdersPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const adminProviders = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as Provider[];
    const ttoProviders = Reflect.getMetadata(
      'providers',
      TrackingTestOrdersModule,
    ) as Provider[];
    const store = new FakeTermsStore();
    const fakeModel = {};
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const buildModule = async (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          {
            provide: getModelToken(FeaturedSearchTerm.name),
            useValue: store.featuredModel,
          },
          {
            provide: getModelToken(SearchBlacklist.name),
            useValue: store.blacklistModel,
          },
          {
            provide: getModelToken(DiscoverSection.name),
            useValue: fakeModel,
          },
          {
            provide: getModelToken(TrackingTestOrder.name),
            useValue: fakeModel,
          },
          MongoSearchTermsAdapter,
          findFactoryProvider(adminProviders, SearchTermsPort),
          MongoDiscoverSectionAdapter,
          findFactoryProvider(adminProviders, DiscoverSectionPort),
          MongoTrackingTestOrdersAdapter,
          findFactoryProvider(ttoProviders, TrackingTestOrdersPort),
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await buildModule(null);
    expect(mongoRef.get(SearchTermsPort)).toBeInstanceOf(
      MongoSearchTermsAdapter,
    );
    expect(mongoRef.get(DiscoverSectionPort)).toBeInstanceOf(
      MongoDiscoverSectionAdapter,
    );
    expect(mongoRef.get(TrackingTestOrdersPort)).toBeInstanceOf(
      MongoTrackingTestOrdersAdapter,
    );

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await buildModule(fakePool);
    expect(pgRef.get(SearchTermsPort)).toBeInstanceOf(
      PostgresSearchTermsAdapter,
    );
    expect(pgRef.get(DiscoverSectionPort)).toBeInstanceOf(
      PostgresDiscoverSectionAdapter,
    );
    expect(pgRef.get(TrackingTestOrdersPort)).toBeInstanceOf(
      PostgresTrackingTestOrdersAdapter,
    );

    await expect(buildModule(null)).rejects.toThrow(
      POSTGRES_POOL_MISSING_MESSAGE,
    );
  });

  it('gives the service the port first, and no featured term or blacklist model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      SearchService,
    ) as unknown[];
    // #6402 Part 25b put the rules port second, in place of its two models.
    expect(params).toEqual([
      SearchTermsPort,
      SearchRulesPort,
      AdminActivityService,
    ]);
    const declared = (Reflect.getMetadata(
      SELF_DECLARED_DEPS_METADATA,
      SearchService,
    ) ?? []) as unknown[];
    expect(declared).toEqual([]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoSearchTermsAdapter);
  });

  it.each([
    [
      'listFeaturedTerms',
      (port: SearchTermsPort) => port.listFeaturedTerms(),
      'FeaturedSearchTerm',
    ],
    [
      'addFeaturedTerm',
      (port: SearchTermsPort) => port.addFeaturedTerm({ term: 'synthetic' }),
      'FeaturedSearchTerm',
    ],
    [
      'featuredTerm',
      (port: SearchTermsPort) => port.featuredTerm(ID),
      'FeaturedSearchTerm',
    ],
    [
      'updateFeaturedTerm',
      (port: SearchTermsPort) => port.updateFeaturedTerm(ID, {}),
      'FeaturedSearchTerm',
    ],
    [
      'deleteFeaturedTerm',
      (port: SearchTermsPort) => port.deleteFeaturedTerm(ID),
      'FeaturedSearchTerm',
    ],
    [
      'reorderFeaturedTerms',
      (port: SearchTermsPort) => port.reorderFeaturedTerms([ID]),
      'FeaturedSearchTerm',
    ],
    [
      'listBlacklist',
      (port: SearchTermsPort) => port.listBlacklist(),
      'SearchBlacklist',
    ],
    [
      'addBlacklistEntry',
      (port: SearchTermsPort) => port.addBlacklistEntry({ term: 'synthetic' }),
      'SearchBlacklist',
    ],
    [
      'blacklistEntry',
      (port: SearchTermsPort) => port.blacklistEntry(ID),
      'SearchBlacklist',
    ],
    [
      'deleteBlacklistEntry',
      (port: SearchTermsPort) => port.deleteBlacklistEntry(ID),
      'SearchBlacklist',
    ],
    [
      'importBlacklist',
      (port: SearchTermsPort) =>
        port.importBlacklist(['synthetic'], 'bulk import'),
      'SearchBlacklist',
    ],
  ])('%s reaches only its own model', async (_name, call, model) => {
    const { port, store } = await wired();
    await call(port);
    expect(store.calls.map((entry) => entry.model)).toEqual([model]);
  });
});
