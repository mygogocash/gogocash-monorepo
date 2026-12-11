import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import { AffiliateCataloguePort } from 'src/affiliate/affiliate-catalogue.port';
import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  ACCESSTRADE_PORT_PROVIDER,
  MongoAccesstradeAdapter,
} from './accesstrade.mongo.adapter';
import { AccesstradeModule } from './accesstrade.module';
import { AccesstradePort } from './accesstrade.port';
import { PostgresAccesstradeAdapter } from './accesstrade.postgres.adapter';

describe('AccesstradeModule Postgres wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  it('imports DataAccessModule', () => {
    const imports =
      (Reflect.getMetadata(
        MODULE_METADATA.IMPORTS,
        AccesstradeModule,
      ) as unknown[]) ?? [];
    expect(imports).toContain(DataAccessModule);
  });

  it('defaults to MongoAccesstradeAdapter when DATA_STORE is unset', async () => {
    delete process.env.DATA_STORE;
    delete process.env.POSTGRES_URL;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ACCESSTRADE_PORT_PROVIDER,
        { provide: getModelToken(Offer.name), useValue: {} },
        { provide: getModelToken(Deeplink.name), useValue: {} },
        { provide: AffiliateCataloguePort, useValue: {} },
        { provide: getModelToken(FeeRate.name), useValue: {} },
      ],
    }).compile();

    expect(moduleRef.get(AccesstradePort)).toBeInstanceOf(
      MongoAccesstradeAdapter,
    );
    await moduleRef.close();
  });

  it('resolves PostgresAccesstradeAdapter when DATA_STORE=postgres and POSTGRES_POOL is provided', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    const fakePool = { query: jest.fn() } as unknown as Pool;
    const moduleRef = await Test.createTestingModule({
      providers: [
        ACCESSTRADE_PORT_PROVIDER,
        { provide: POSTGRES_POOL, useValue: fakePool },
      ],
    }).compile();

    expect(moduleRef.get(AccesstradePort)).toBeInstanceOf(
      PostgresAccesstradeAdapter,
    );
    await moduleRef.close();
  });

  it('fails closed when DATA_STORE=postgres without POSTGRES_POOL', async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full';
    await expect(
      Test.createTestingModule({
        providers: [
          ACCESSTRADE_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: null },
        ],
      }).compile(),
    ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
  });
});
