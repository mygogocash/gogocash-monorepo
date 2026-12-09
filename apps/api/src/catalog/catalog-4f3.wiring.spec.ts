import 'reflect-metadata';

import { Test } from '@nestjs/testing';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';

import {
  CATALOG_BANNERS_PORT_PROVIDER,
  MongoCatalogBannersAdapter,
} from './catalog-banners.mongo.adapter';
import { CatalogBannersPort } from './catalog-banners.port';
import { PostgresCatalogBannersAdapter } from './catalog-banners.postgres.adapter';
import {
  CATALOG_PRODUCTS_PORT_PROVIDER,
  MongoCatalogProductsAdapter,
} from './catalog-products.mongo.adapter';
import { CatalogProductsPort } from './catalog-products.port';
import { PostgresCatalogProductsAdapter } from './catalog-products.postgres.adapter';
import { CatalogModule } from './catalog.module';
import {
  COMMERCE_CART_PORT_PROVIDER,
  MongoCommerceCartAdapter,
} from './commerce-cart.mongo.adapter';
import { CommerceCartPort } from './commerce-cart.port';
import { PostgresCommerceCartAdapter } from './commerce-cart.postgres.adapter';
import {
  COMMERCE_ORDERS_PORT_PROVIDER,
  MongoCommerceOrdersAdapter,
} from './commerce-orders.mongo.adapter';
import { CommerceOrdersPort } from './commerce-orders.port';
import { PostgresCommerceOrdersAdapter } from './commerce-orders.postgres.adapter';
import { Cart } from './schemas/cart.schema';
import { CatalogBanner } from './schemas/catalog-banner.schema';
import { CatalogProduct } from './schemas/catalog-product.schema';
import { InventoryReservation } from './schemas/inventory-reservation.schema';
import { CommerceOrder } from './schemas/order.schema';
import { PaymentAttempt } from './schemas/payment-attempt.schema';

describe('Catalog Wave 4F-3 port wiring', () => {
  const prevDataStore = process.env.DATA_STORE;
  const prevPgUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (prevDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = prevDataStore;
    if (prevPgUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = prevPgUrl;
  });

  it('registers DataAccessModule and all four port providers in CatalogModule', () => {
    const imports =
      (Reflect.getMetadata('imports', CatalogModule) as unknown[]) ?? [];
    const providers =
      (Reflect.getMetadata('providers', CatalogModule) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(CATALOG_BANNERS_PORT_PROVIDER);
    expect(providers).toContain(CATALOG_PRODUCTS_PORT_PROVIDER);
    expect(providers).toContain(COMMERCE_CART_PORT_PROVIDER);
    expect(providers).toContain(COMMERCE_ORDERS_PORT_PROVIDER);
  });

  it('resolves Mongo adapters when DATA_STORE=mongo', async () => {
    process.env.DATA_STORE = 'mongo';
    const stubModel = {} as never;
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: getModelToken(CatalogBanner.name), useValue: stubModel },
        { provide: getModelToken(CatalogProduct.name), useValue: stubModel },
        { provide: getModelToken(Cart.name), useValue: stubModel },
        { provide: getModelToken(CommerceOrder.name), useValue: stubModel },
        {
          provide: getModelToken(InventoryReservation.name),
          useValue: stubModel,
        },
        { provide: getModelToken(PaymentAttempt.name), useValue: stubModel },
        { provide: getModelToken(User.name), useValue: stubModel },
        { provide: getConnectionToken(), useValue: {} },
        CATALOG_BANNERS_PORT_PROVIDER,
        CATALOG_PRODUCTS_PORT_PROVIDER,
        COMMERCE_CART_PORT_PROVIDER,
        COMMERCE_ORDERS_PORT_PROVIDER,
      ],
    }).compile();

    expect(moduleRef.get(CatalogBannersPort)).toBeInstanceOf(
      MongoCatalogBannersAdapter,
    );
    expect(moduleRef.get(CatalogProductsPort)).toBeInstanceOf(
      MongoCatalogProductsAdapter,
    );
    expect(moduleRef.get(CommerceCartPort)).toBeInstanceOf(
      MongoCommerceCartAdapter,
    );
    expect(moduleRef.get(CommerceOrdersPort)).toBeInstanceOf(
      MongoCommerceOrdersAdapter,
    );
  });

  it('resolves Postgres adapters with zero Mongoose models when DATA_STORE=postgres', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';
    const stubPool = {
      query: jest.fn(),
      connect: jest.fn(),
    } as unknown as Pool;

    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: POSTGRES_POOL, useValue: stubPool },
        CATALOG_BANNERS_PORT_PROVIDER,
        CATALOG_PRODUCTS_PORT_PROVIDER,
        COMMERCE_CART_PORT_PROVIDER,
        COMMERCE_ORDERS_PORT_PROVIDER,
      ],
    }).compile();

    expect(moduleRef.get(CatalogBannersPort)).toBeInstanceOf(
      PostgresCatalogBannersAdapter,
    );
    expect(moduleRef.get(CatalogProductsPort)).toBeInstanceOf(
      PostgresCatalogProductsAdapter,
    );
    expect(moduleRef.get(CommerceCartPort)).toBeInstanceOf(
      PostgresCommerceCartAdapter,
    );
    expect(moduleRef.get(CommerceOrdersPort)).toBeInstanceOf(
      PostgresCommerceOrdersAdapter,
    );
  });

  it.each([
    ['CatalogBannersPort', CATALOG_BANNERS_PORT_PROVIDER],
    ['CatalogProductsPort', CATALOG_PRODUCTS_PORT_PROVIDER],
    ['CommerceCartPort', COMMERCE_CART_PORT_PROVIDER],
    ['CommerceOrdersPort', COMMERCE_ORDERS_PORT_PROVIDER],
  ])(
    'fails closed with POSTGRES_POOL_MISSING_MESSAGE for %s when DATA_STORE=postgres without POSTGRES_POOL',
    async (_label, provider) => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgres://postgres:postgres@127.0.0.1:5432/postgres?sslmode=require';

      await expect(
        Test.createTestingModule({
          providers: [provider],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    },
  );
});
