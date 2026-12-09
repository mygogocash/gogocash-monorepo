import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { ShopLink } from 'src/admin/shop-links/schemas/shop-link.schema';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';

import { ShopLinksMemberModule } from './shop-links-member.module';
import {
  MongoShopLinksMemberAdapter,
  SHOP_LINKS_MEMBER_PORT_PROVIDER,
} from './shop-links-member.mongo.adapter';
import { ShopLinksMemberPort } from './shop-links-member.port';
import { PostgresShopLinksMemberAdapter } from './shop-links-member.postgres.adapter';

const VALID_POSTGRES_URL =
  'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';

const fakePool = {
  query: jest.fn(),
  connect: jest.fn(),
  end: jest.fn(),
} as unknown as Pool;

describe('ShopLinksMemberModule DATA_STORE wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('imports DataAccessModule and switches ShopLinksMemberPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      ShopLinksMemberModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      ShopLinksMemberModule,
    ) ?? []) as unknown[];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(SHOP_LINKS_MEMBER_PORT_PROVIDER);

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          SHOP_LINKS_MEMBER_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(ShopLink.name), useValue: {} },
          { provide: getModelToken(Offer.name), useValue: {} },
        ],
      }).compile();

    delete process.env.DATA_STORE;
    const mongoRef = await build(null);
    expect(mongoRef.get(ShopLinksMemberPort)).toBeInstanceOf(
      MongoShopLinksMemberAdapter,
    );
    await mongoRef.close();

    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL = VALID_POSTGRES_URL;
    const pgRef = await build(fakePool);
    expect(pgRef.get(ShopLinksMemberPort)).toBeInstanceOf(
      PostgresShopLinksMemberAdapter,
    );
    await pgRef.close();

    await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
