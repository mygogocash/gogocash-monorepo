import type { Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { User } from './schemas/user.schema';
import { UserDataModule } from './user-data.module';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';
import { UserReadPort } from './user-read.port';
import { PostgresUserReadAdapter } from './user-read.postgres.adapter';

describe('UserDataModule wiring (#6399)', () => {
  it('imports DataAccessModule and exports UserReadPort', () => {
    const imports =
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, UserDataModule) as
        unknown[] | undefined) ?? [];
    const exportsList =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, UserDataModule) as
        unknown[] | undefined) ?? [];
    expect(imports).toContain(DataAccessModule);
    expect(exportsList).toContain(UserReadPort);
  });

  it('switches UserReadPort between Mongo and Postgres based on DATA_STORE', async () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, UserDataModule) as
        Provider[] | undefined) ?? [];
    const storeProviders = providers.filter(
      (provider) =>
        provider === MongoUserReadAdapter ||
        (typeof provider === 'object' &&
          'provide' in provider &&
          provider.provide === UserReadPort),
    );
    const modelProviders = [
      { provide: getModelToken(User.name), useValue: {} },
    ];

    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      const mongoRef = await Test.createTestingModule({
        providers: [...storeProviders, ...modelProviders],
      }).compile();
      expect(mongoRef.get(UserReadPort)).toBeInstanceOf(MongoUserReadAdapter);

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = [
        'postgresql://test_user',
        ':test_password',
        '@localhost:5432/test_db?sslmode=require',
      ].join('');
      const pgRef = await Test.createTestingModule({
        providers: [
          ...storeProviders,
          ...modelProviders,
          {
            provide: POSTGRES_POOL,
            useValue: { query: jest.fn() } as unknown as Pool,
          },
        ],
      }).compile();
      expect(pgRef.get(UserReadPort)).toBeInstanceOf(PostgresUserReadAdapter);

      await expect(
        Test.createTestingModule({
          providers: [...storeProviders, ...modelProviders],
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
