import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Category } from 'src/offer/schemas/category.schema';

import {
  BRAND_CATEGORY_LIST_PORT_PROVIDER,
  MongoBrandCategoryListAdapter,
} from './brand-category-list.mongo.adapter';
import { BrandCategoryListPort } from './brand-category-list.port';
import { PostgresBrandCategoryListAdapter } from './brand-category-list.postgres.adapter';
import { BrandModule } from './brand.module';

describe('BrandModule BrandCategoryListPort DATA_STORE wiring (#6464 Part 2)', () => {
  const previousDataStore = process.env.DATA_STORE;
  const previousPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (previousDataStore === undefined) {
      delete process.env.DATA_STORE;
    } else {
      process.env.DATA_STORE = previousDataStore;
    }
    if (previousPostgresUrl === undefined) {
      delete process.env.POSTGRES_URL;
    } else {
      process.env.POSTGRES_URL = previousPostgresUrl;
    }
  });

  it('imports DataAccessModule and registers BRAND_CATEGORY_LIST_PORT_PROVIDER in BrandModule', () => {
    const imports = Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      BrandModule,
    ) as unknown[];
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      BrandModule,
    ) as unknown[];

    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(BRAND_CATEGORY_LIST_PORT_PROVIDER);
  });

  it('selects MongoBrandCategoryListAdapter when DATA_STORE is unset or mongo', async () => {
    delete process.env.DATA_STORE;
    const moduleRef = await Test.createTestingModule({
      providers: [
        BRAND_CATEGORY_LIST_PORT_PROVIDER,
        { provide: getModelToken(Category.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(BrandCategoryListPort)).toBeInstanceOf(
      MongoBrandCategoryListAdapter,
    );
    await moduleRef.close();
  });

  it('selects PostgresBrandCategoryListAdapter when DATA_STORE=postgres and POSTGRES_POOL is bound', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
    } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        BRAND_CATEGORY_LIST_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    expect(moduleRef.get(BrandCategoryListPort)).toBeInstanceOf(
      PostgresBrandCategoryListAdapter,
    );
    await moduleRef.close();
  });

  it('fails closed with POSTGRES_POOL_MISSING_MESSAGE when DATA_STORE=postgres lacks POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgresql://user:pass@localhost:5432/gogocash?sslmode=verify-full';

    await expect(
      Test.createTestingModule({
        providers: [
          BRAND_CATEGORY_LIST_PORT_PROVIDER,
          { provide: getModelToken(Category.name), useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
