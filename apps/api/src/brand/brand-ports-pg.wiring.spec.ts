import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  BRAND_COUNTRIES_PORT_PROVIDER,
  MongoBrandCountriesAdapter,
} from './brand-countries.mongo.adapter';
import { BrandCountriesPort } from './brand-countries.port';
import { PostgresBrandCountriesAdapter } from './brand-countries.postgres.adapter';
import { BrandReadModule } from './brand-read.module';
import {
  BRAND_READ_PORT_PROVIDER,
  MongoBrandReadAdapter,
} from './brand-read.mongo.adapter';
import { BrandReadPort } from './brand-read.port';
import { PostgresBrandReadAdapter } from './brand-read.postgres.adapter';
import {
  BRAND_ROUTES_PORT_PROVIDER,
  MongoBrandRoutesAdapter,
} from './brand-routes.mongo.adapter';
import { BrandRoutesPort } from './brand-routes.port';
import { PostgresBrandRoutesAdapter } from './brand-routes.postgres.adapter';
import { BrandModule } from './brand.module';
import { BrandRoute } from './schemas/brand-route.schema';
import { Brand } from './schemas/brand.schema';

const VALID_POSTGRES_URL =
  'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';

const fakePool = {
  query: jest.fn(),
  connect: jest.fn(),
  end: jest.fn(),
} as unknown as Pool;

describe('BrandModule & BrandReadModule Wave 3D-5a DATA_STORE wiring', () => {
  const originalDataStore = process.env.DATA_STORE;
  const originalPostgresUrl = process.env.POSTGRES_URL;

  afterEach(() => {
    if (originalDataStore === undefined) delete process.env.DATA_STORE;
    else process.env.DATA_STORE = originalDataStore;
    if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
    else process.env.POSTGRES_URL = originalPostgresUrl;
  });

  const cases = [
    {
      name: 'BrandCountriesPort',
      moduleClass: BrandModule,
      token: BrandCountriesPort,
      provider: BRAND_COUNTRIES_PORT_PROVIDER,
      pgAdapter: PostgresBrandCountriesAdapter,
      mongoAdapter: MongoBrandCountriesAdapter,
      modelTokens: [Brand.name, Offer.name],
    },
    {
      name: 'BrandReadPort',
      moduleClass: BrandReadModule,
      token: BrandReadPort,
      provider: BRAND_READ_PORT_PROVIDER,
      pgAdapter: PostgresBrandReadAdapter,
      mongoAdapter: MongoBrandReadAdapter,
      modelTokens: [Brand.name, Offer.name, FeeRate.name, BrandRoute.name],
    },
    {
      name: 'BrandRoutesPort',
      moduleClass: BrandModule,
      token: BrandRoutesPort,
      provider: BRAND_ROUTES_PORT_PROVIDER,
      pgAdapter: PostgresBrandRoutesAdapter,
      mongoAdapter: MongoBrandRoutesAdapter,
      modelTokens: [BrandRoute.name, Brand.name, Offer.name],
    },
  ] as const;

  describe.each(cases)(
    '$name',
    ({
      moduleClass,
      token,
      provider,
      pgAdapter,
      mongoAdapter,
      modelTokens,
    }) => {
      it('registers DataAccessModule and switches on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
        const imports = (Reflect.getMetadata(
          MODULE_METADATA.IMPORTS,
          moduleClass,
        ) ?? []) as unknown[];
        const providers = (Reflect.getMetadata(
          MODULE_METADATA.PROVIDERS,
          moduleClass,
        ) ?? []) as unknown[];

        expect(imports).toContain(DataAccessModule);
        expect(providers).toContain(provider);

        const build = (poolValue: Pool | null) =>
          Test.createTestingModule({
            providers: [
              provider,
              { provide: POSTGRES_POOL, useValue: poolValue },
              ...modelTokens.map((m) => ({
                provide: getModelToken(m),
                useValue: {},
              })),
            ],
          }).compile();

        delete process.env.DATA_STORE;
        const mongoRef = await build(null);
        expect(mongoRef.get(token)).toBeInstanceOf(mongoAdapter);
        await mongoRef.close();

        process.env.DATA_STORE = 'postgres';
        process.env.POSTGRES_URL = VALID_POSTGRES_URL;
        const pgRef = await build(fakePool);
        expect(pgRef.get(token)).toBeInstanceOf(pgAdapter);
        await pgRef.close();

        await expect(build(null)).rejects.toThrow(
          POSTGRES_POOL_MISSING_MESSAGE,
        );
      });
    },
  );
});
