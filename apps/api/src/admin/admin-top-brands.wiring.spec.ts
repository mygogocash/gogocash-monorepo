import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { Brand } from 'src/brand/schemas/brand.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';

import {
  ADMIN_TOP_BRANDS_PORT_PROVIDER,
  MongoAdminTopBrandsAdapter,
} from './admin-top-brands.mongo.adapter';
import { AdminTopBrandsPort } from './admin-top-brands.port';
import { PostgresAdminTopBrandsAdapter } from './admin-top-brands.postgres.adapter';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import { FakeTopBrandStore } from './testing/fake-admin-top-brands-models';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';

/**
 * #6402 Part 27c: the admin Top brands port is wired as production wires it.
 * `AdminModule` (and the recorded offer routes' module) lists the provider;
 * `AdminService` takes the port LAST, so no positional argument moves, and
 * not as `@Optional()`, so a module without the provider fails to boot; it
 * keeps the TopBrandConfig and Brand models in their places (the first for the
 * offer module's membership bridge, until Part 43; both go in Part 44), so
 * the port is the only way it reads or writes the Top brands config; and the
 * adapter gets each model by its own token: each token has its own stand-in,
 * which logs its own model's name, so a crossed `@InjectModel` sends a call to
 * another model and fails here. (`admin/admin.service.ts` joins the lint list
 * only in #6402 Part 44.)
 */
async function wired() {
  const store = FakeTopBrandStore.working();
  const moduleRef = await Test.createTestingModule({
    providers: [
      ADMIN_TOP_BRANDS_PORT_PROVIDER,
      {
        provide: getModelToken(TopBrandConfig.name),
        useValue: store.configModel,
      },
      { provide: getModelToken(Offer.name), useValue: store.offerModel },
      { provide: getModelToken(Brand.name), useValue: store.brandModel },
    ],
  }).compile();
  return { port: moduleRef.get(AdminTopBrandsPort), store };
}

const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

const OFFER_ID = '6427fa000000000000000001';
const BRAND_ID = '6427fa000000000000000002';
const LIST = [{ offerId: OFFER_ID, cashback: '' }];

describe("the admin Top brands port's wiring (#6402 Part 27c)", () => {
  it('lists the service and the port provider in AdminModule and in the recorded offer routes module', () => {
    for (const module of [AdminModule, AdminOfferRoutesRecordedModule]) {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        module,
      ) as unknown[];
      expect(providers).toContain(AdminService);
      expect(providers).toContain(ADMIN_TOP_BRANDS_PORT_PROVIDER);
    }
  });

  it('gives AdminService the port at index 34, once, and not as optional', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    expect(params.indexOf(AdminTopBrandsPort)).toBe(34);
    expect(params.filter((param) => param === AdminTopBrandsPort)).toHaveLength(
      1,
    );
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      AdminService,
    ) ?? []) as number[];
    expect(optional).not.toContain(34);
  });

  it('refuses to build AdminService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [AdminService] })
        // Every other dependency gets a stand-in; the port none, so Nest
        // throws its own "can't resolve" error for it.
        .useMocker((token) => (token === AdminTopBrandsPort ? undefined : {}))
        .compile(),
    ).rejects.toThrow(/AdminTopBrandsPort/);
  });

  it('injects the TopBrandConfig and Brand models only into the adapter', () => {
    const serviceTokens = declaredOf(AdminService).map(({ param }) => param);
    expect(serviceTokens).not.toContain(getModelToken(TopBrandConfig.name));
    expect(serviceTokens).not.toContain(getModelToken(Brand.name));
  });

  it("injects the adapter's three models by their own tokens, in order", () => {
    expect(declaredOf(MongoAdminTopBrandsAdapter).map((d) => d.param)).toEqual([
      getModelToken(TopBrandConfig.name),
      getModelToken(Offer.name),
      getModelToken(Brand.name),
    ]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoAdminTopBrandsAdapter);
  });

  it.each([
    [
      'topBrandConfig (any market)',
      (port: AdminTopBrandsPort) => port.topBrandConfig({ by: 'any-market' }),
      TopBrandConfig.name,
    ],
    [
      'topBrandConfig (one market)',
      (port: AdminTopBrandsPort) =>
        port.topBrandConfig({ by: 'market', market: 'VN' }),
      TopBrandConfig.name,
    ],
    [
      'writeTopBrandLists (any market)',
      (port: AdminTopBrandsPort) =>
        port.writeTopBrandLists({ by: 'any-market' }, LIST, LIST),
      TopBrandConfig.name,
    ],
    [
      'writeTopBrandLists (one market)',
      (port: AdminTopBrandsPort) =>
        port.writeTopBrandLists({ by: 'market', market: 'VN' }, LIST, LIST),
      TopBrandConfig.name,
    ],
    [
      'listedOffers',
      (port: AdminTopBrandsPort) => port.listedOffers([OFFER_ID]),
      Offer.name,
    ],
    [
      'listedBrands',
      (port: AdminTopBrandsPort) => port.listedBrands([BRAND_ID]),
      Brand.name,
    ],
    [
      'offerBrandLinks',
      (port: AdminTopBrandsPort) => port.offerBrandLinks([OFFER_ID]),
      Offer.name,
    ],
    [
      'activityOffers',
      (port: AdminTopBrandsPort) => port.activityOffers([OFFER_ID]),
      Offer.name,
    ],
    [
      'activityBrands',
      (port: AdminTopBrandsPort) => port.activityBrands([BRAND_ID]),
      Brand.name,
    ],
  ])('%s reaches only its own model', async (_name, call, model) => {
    const { port, store } = await wired();
    await call(port);
    expect(store.calls.map((entry) => entry.model)).toEqual([model]);
  });

  it('switches AdminTopBrandsPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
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
          ADMIN_TOP_BRANDS_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(AdminTopBrandsPort)).toBeInstanceOf(
        PostgresAdminTopBrandsAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ADMIN_TOP_BRANDS_PORT_PROVIDER,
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
