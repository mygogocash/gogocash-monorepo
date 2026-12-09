import type { FactoryProvider, Provider } from '@nestjs/common';
import { MODULE_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from '../data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../data-access/transaction.mongo.adapter';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import {
  COUNTRIES_PORT_PROVIDER,
  MongoCountriesAdapter,
} from './countries.mongo.adapter';
import { CountriesModule } from './countries.module';
import { CountriesPort } from './countries.port';
import { PostgresCountriesAdapter } from './countries.postgres.adapter';
import { CountriesService } from './countries.service';
import { CountryEntry } from './schemas/country.schema';

const VALID_POSTGRES_URL =
  'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';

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

/*
 * #5650: the create takes the scope service as @Optional() and answers 403
 * without it, so a module that stopped importing AdminScopeModule would
 * still boot and refuse head office too; no unit test of the controller or
 * the service would notice. Hence this pin.
 */
describe('CountriesModule (#5650)', () => {
  it('imports AdminScopeModule, so adding a country reads the admin’s scope instead of refusing everyone', () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      CountriesModule,
    ) ?? []) as unknown[];

    expect(imports).toEqual(expect.arrayContaining([AdminScopeModule]));
  });

  it('takes the admin region model in its own adapter, and the service holds no model (#6395)', () => {
    expect(COUNTRIES_PORT_PROVIDER).toEqual({
      provide: CountriesPort,
      useClass: MongoCountriesAdapter,
    });
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, CountriesService) as unknown[],
    ).toEqual([CountriesPort, AdminActivityService]);
    expect(
      Reflect.getMetadata('self:paramtypes', CountriesService),
    ).toBeUndefined();
    // The adapter takes the registry model, then AdminRegion, which the
    // imported AdminScopeModule exports.
    expect(
      Reflect.getMetadata('self:paramtypes', MongoCountriesAdapter),
    ).toEqual([
      { index: 1, param: getModelToken(AdminRegion.name) },
      { index: 0, param: getModelToken(CountryEntry.name) },
    ]);
  });

  it('imports DataAccessModule and switches CountriesPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      CountriesModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      CountriesModule,
    ) ?? []) as Provider[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(MongoCountriesAdapter);

    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    const fakePool = {
      query: jest.fn(),
      connect: jest.fn(),
      end: jest.fn(),
    } as unknown as Pool;

    const build = (poolValue: Pool | null) =>
      Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: poolValue },
          { provide: getModelToken(CountryEntry.name), useValue: {} },
          { provide: getModelToken(AdminRegion.name), useValue: {} },
          MongoCountriesAdapter,
          findFactoryProvider(providers, CountriesPort),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await build(null);
      expect(mongoRef.get(CountriesPort)).toBeInstanceOf(MongoCountriesAdapter);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await build(fakePool);
      expect(pgRef.get(CountriesPort)).toBeInstanceOf(PostgresCountriesAdapter);

      await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });
});
