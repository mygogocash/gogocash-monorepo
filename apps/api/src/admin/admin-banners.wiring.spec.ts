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
import {
  ALL_BRAND_BANNER_MODEL,
  Banner,
} from 'src/offer/schemas/banner.schema';
import { SPECIFIC_PAGE_BANNER_MODEL } from 'src/offer/schemas/specific-page-banner.schema';

import {
  ADMIN_BANNERS_PORT_PROVIDER,
  MongoAdminBannersAdapter,
} from './admin-banners.mongo.adapter';
import { AdminBannersPort } from './admin-banners.port';
import { PostgresAdminBannersAdapter } from './admin-banners.postgres.adapter';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import { FakeBannerStore } from './testing/fake-admin-banner-models';

/**
 * #6402 Part 27: the admin banners port is wired as production wires it.
 * `AdminModule` lists the provider; `AdminService` takes the port and none of
 * the three banner models (`admin/admin.service.ts` is not on the
 * data-access layer's lint list until #6402 Part 44, so this is the check
 * that refuses a banner model injected into the service again); and the
 * adapter gets the model of its own token: each token has its own stand-in,
 * which logs its own model's name, so a crossed `@InjectModel` sends a call
 * to another model and fails here.
 */
async function wired() {
  const store = FakeBannerStore.working();
  const moduleRef = await Test.createTestingModule({
    providers: [
      ADMIN_BANNERS_PORT_PROVIDER,
      { provide: getModelToken(Banner.name), useValue: store.homeModel },
      {
        provide: getModelToken(SPECIFIC_PAGE_BANNER_MODEL),
        useValue: store.pageModel,
      },
      {
        provide: getModelToken(ALL_BRAND_BANNER_MODEL),
        useValue: store.legacyModel,
      },
    ],
  }).compile();
  return { port: moduleRef.get(AdminBannersPort), store };
}

const ID = '6427f8000000000000000001';
const FIELDS = { link_1: 'https://shop.example.invalid/wired' };

describe("the admin banners port's wiring (#6402 Part 27)", () => {
  it('lists the service and the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(AdminService);
    expect(providers).toContain(ADMIN_BANNERS_PORT_PROVIDER);
  });

  it('gives AdminService the port in the place of the three banner models, and none of their tokens', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    expect(params.indexOf(AdminBannersPort)).toBe(11);
    expect(params.filter((param) => param === AdminBannersPort)).toHaveLength(
      1,
    );
    const declared = (
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, AdminService) ??
        []) as Array<{ index: number; param: unknown }>
    ).map((entry) => entry.param);
    for (const token of [
      getModelToken(Banner.name),
      getModelToken(SPECIFIC_PAGE_BANNER_MODEL),
      getModelToken(ALL_BRAND_BANNER_MODEL),
    ]) {
      expect(declared).not.toContain(token);
    }
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoAdminBannersAdapter);
  });

  it.each([
    [
      'homeBanner',
      (port: AdminBannersPort) => port.homeBanner({ by: 'id', id: ID }),
      'Banner',
    ],
    [
      'writeHomeBanner',
      (port: AdminBannersPort) =>
        port.writeHomeBanner({ by: 'market', market: 'VN' }, FIELDS),
      'Banner',
    ],
    [
      'pageBanner',
      (port: AdminBannersPort) =>
        port.pageBanner({ by: 'untagged', target: 'all-shops' }),
      'SpecificPageBanner',
    ],
    [
      'writePageBanner',
      (port: AdminBannersPort) =>
        port.writePageBanner({ by: 'untagged', target: 'all-shops' }, FIELDS),
      'SpecificPageBanner',
    ],
    [
      'legacyAllBrandBanner',
      (port: AdminBannersPort) => port.legacyAllBrandBanner(),
      'AllBrandBanner',
    ],
  ])('%s reaches only its own model', async (_name, call, model) => {
    const { port, store } = await wired();
    await call(port);
    expect(store.calls.map((entry) => entry.model)).toEqual([model]);
  });

  it('switches AdminBannersPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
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
          ADMIN_BANNERS_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(AdminBannersPort)).toBeInstanceOf(
        PostgresAdminBannersAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ADMIN_BANNERS_PORT_PROVIDER,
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
