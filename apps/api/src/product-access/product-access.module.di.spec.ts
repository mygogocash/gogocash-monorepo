import type { FactoryProvider, Provider } from '@nestjs/common';
import { Global, Module } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AppChromeModule } from 'src/app-chrome/app-chrome.module';
import { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import { UserReadPort } from 'src/user/user-read.port';

import { ProductAccessGate } from './product-access-gate';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { MongoProductAccessAdapter } from './product-access.mongo.adapter';
import { ProductAccessModule } from './product-access.module';
import { ProductAccessPort } from './product-access.port';
import { PostgresProductAccessAdapter } from './product-access.postgres.adapter';
import { ProductAccessService } from './product-access.service';
import { ProductAccessGrant } from './schemas/product-access-grant.schema';
import { ProductAccess } from './schemas/product-access.schema';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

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

@Global()
@Module({
  providers: [{ provide: getConnectionToken(), useValue: {} }],
  exports: [getConnectionToken()],
})
class FakeConnectionModule {}

@Module({
  providers: [{ provide: AdminScopeService, useValue: {} }],
  exports: [AdminScopeService],
})
class FakeAdminScopeModule {}

@Module({
  providers: [{ provide: AdminActivityService, useValue: {} }],
  exports: [AdminActivityService],
})
class FakeAdminActivityModule {}

@Module({
  providers: [{ provide: AppChromeService, useValue: {} }],
  exports: [AppChromeService],
})
class FakeAppChromeModule {}

@Module({
  providers: [{ provide: UserReadPort, useValue: {} }],
  exports: [UserReadPort],
})
class FakeUserDataModule {}

describe('ProductAccessModule DI compilation', () => {
  it('resolves ProductAccessPort to MongoProductAccessAdapter and the services without a database', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        FakeConnectionModule,
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        ProductAccessModule,
      ],
    })
      .overrideModule(AdminScopeModule)
      .useModule(FakeAdminScopeModule)
      .overrideModule(AdminActivityModule)
      .useModule(FakeAdminActivityModule)
      .overrideModule(AppChromeModule)
      .useModule(FakeAppChromeModule)
      .overrideModule(UserDataModule)
      .useModule(FakeUserDataModule)
      .overrideProvider(getModelToken(ProductAccess.name))
      .useValue({})
      .overrideProvider(getModelToken(ProductAccessGrant.name))
      .useValue({})
      .overrideProvider(getModelToken(User.name))
      .useValue({})
      .compile();

    try {
      expect(moduleRef.get(ProductAccessPort)).toBeInstanceOf(
        MongoProductAccessAdapter,
      );
      expect(moduleRef.get(ProductAccessService)).toBeInstanceOf(
        ProductAccessService,
      );
      expect(moduleRef.get(ProductAccessSummaryService)).toBeInstanceOf(
        ProductAccessSummaryService,
      );
      expect(moduleRef.get(ProductAccessGate)).toBeInstanceOf(
        ProductAccessGate,
      );
    } finally {
      await moduleRef.close();
    }
  });

  it('imports DataAccessModule and switches ProductAccessPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      ProductAccessModule,
    ) ?? []) as unknown[];
    const providers = (Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      ProductAccessModule,
    ) ?? []) as Provider[];
    expect(imports).toContain(DataAccessModule);
    expect(providers).toContain(MongoProductAccessAdapter);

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
          { provide: getModelToken(ProductAccess.name), useValue: {} },
          { provide: getModelToken(ProductAccessGrant.name), useValue: {} },
          { provide: getModelToken(User.name), useValue: {} },
          MongoProductAccessAdapter,
          findFactoryProvider(providers, ProductAccessPort),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await build(null);
      expect(mongoRef.get(ProductAccessPort)).toBeInstanceOf(
        MongoProductAccessAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await build(fakePool);
      expect(pgRef.get(ProductAccessPort)).toBeInstanceOf(
        PostgresProductAccessAdapter,
      );

      await expect(build(null)).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });
});
