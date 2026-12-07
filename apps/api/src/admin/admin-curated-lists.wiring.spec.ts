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
import { LandingRailConfig } from 'src/offer/schemas/landing-rail-config.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  ADMIN_CURATED_LISTS_PORT_PROVIDER,
  MongoAdminCuratedListsAdapter,
} from './admin-curated-lists.mongo.adapter';
import { AdminCuratedListsPort } from './admin-curated-lists.port';
import { PostgresAdminCuratedListsAdapter } from './admin-curated-lists.postgres.adapter';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import { FakeCuratedStore } from './testing/fake-admin-curated-models';

/**
 * #6402 Part 27b: the admin curated-lists port is wired as production wires
 * it. `AdminModule` lists the provider; `AdminService` takes the port in the
 * place of the LandingRailConfig model and no longer injects that model
 * (`admin/admin.service.ts` is not on the data-access layer's lint list until
 * #6402 Part 44, so this is the check that refuses the model injected into
 * the service again); and the adapter gets the model of its own token: each
 * token has its own stand-in, which logs its own model's name, so a crossed
 * `@InjectModel` sends a call to the other model and fails here.
 */
async function wired() {
  const store = FakeCuratedStore.working();
  const moduleRef = await Test.createTestingModule({
    providers: [
      ADMIN_CURATED_LISTS_PORT_PROVIDER,
      {
        provide: getModelToken(LandingRailConfig.name),
        useValue: store.railModel,
      },
      { provide: getModelToken(Offer.name), useValue: store.offerModel },
    ],
  }).compile();
  return { port: moduleRef.get(AdminCuratedListsPort), store };
}

const ID = '6427fa000000000000000001';
const RAIL = {
  railId: 'trending',
  title: 'Trending',
  emoji: '',
  link: '/brand',
  cardVariant: 'brandLogoBadge',
  position: 0,
  enabled: true,
  brands: [],
  brandsDesktop: [],
  brandsMobile: [],
};

describe("the admin curated-lists port's wiring (#6402 Part 27b)", () => {
  it('lists the service and the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(AdminService);
    expect(providers).toContain(ADMIN_CURATED_LISTS_PORT_PROVIDER);
  });

  it('gives AdminService the port in the place of the LandingRailConfig model, and not that model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    expect(params.indexOf(AdminCuratedListsPort)).toBe(12);
    expect(
      params.filter((param) => param === AdminCuratedListsPort),
    ).toHaveLength(1);
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, AdminService) ??
        []) as Array<{ index: number; param: unknown }>
    ).map((entry) => entry.param);
    expect(declared).not.toContain(getModelToken(LandingRailConfig.name));
  });

  it("injects the adapter's two models by their own tokens, in order", () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoAdminCuratedListsAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.param);
    expect(declared).toEqual([
      getModelToken(LandingRailConfig.name),
      getModelToken(Offer.name),
    ]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoAdminCuratedListsAdapter);
  });

  it.each([
    [
      'landingRails (every market)',
      (port: AdminCuratedListsPort) =>
        port.landingRails({ by: 'every-market' }),
      LandingRailConfig.name,
    ],
    [
      'landingRails (one market)',
      (port: AdminCuratedListsPort) =>
        port.landingRails({ by: 'market', market: 'VN' }),
      LandingRailConfig.name,
    ],
    [
      'removeLandingRailsExcept',
      (port: AdminCuratedListsPort) =>
        port.removeLandingRailsExcept({ by: 'market', market: 'VN' }, []),
      LandingRailConfig.name,
    ],
    [
      'writeLandingRail',
      (port: AdminCuratedListsPort) =>
        port.writeLandingRail({ by: 'market', market: 'VN' }, RAIL),
      LandingRailConfig.name,
    ],
    [
      'railOffers',
      (port: AdminCuratedListsPort) => port.railOffers([ID]),
      Offer.name,
    ],
    [
      'curatableOffers',
      (port: AdminCuratedListsPort) => port.curatableOffers([ID]),
      Offer.name,
    ],
  ])('%s reaches only its own model', async (_name, call, model) => {
    const { port, store } = await wired();
    await call(port);
    expect(store.calls.map((entry) => entry.model)).toEqual([model]);
  });

  it('switches AdminCuratedListsPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    try {
      expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
        expect.arrayContaining([DataAccessModule]),
      );
      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
        end: jest.fn(),
      } as unknown as Pool;
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ADMIN_CURATED_LISTS_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(AdminCuratedListsPort)).toBeInstanceOf(
        PostgresAdminCuratedListsAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ADMIN_CURATED_LISTS_PORT_PROVIDER,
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
});
