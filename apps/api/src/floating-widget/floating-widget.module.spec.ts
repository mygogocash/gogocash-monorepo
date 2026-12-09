import type { FactoryProvider, Provider } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { CountriesModule } from 'src/countries/countries.module';
import { MediaModule } from 'src/media/media.module';

import { FloatingWidgetAdminController } from './floating-widget-admin.controller';
import { FloatingWidgetController } from './floating-widget.controller';
import { FloatingWidgetModule } from './floating-widget.module';
import { MongoFloatingWidgetAdapter } from './floating-widget.mongo.adapter';
import { FloatingWidgetPort } from './floating-widget.port';
import { PostgresFloatingWidgetAdapter } from './floating-widget.postgres.adapter';
import { FloatingWidgetService } from './floating-widget.service';
import {
  FLOATING_WIDGET_SET_COLLECTION,
  FloatingWidgetSet,
  FloatingWidgetSetSchema,
} from './schemas/floating-widget-set.schema';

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

/**
 * Registration on the root AppModule belongs to the I-api integrator slice;
 * this spec proves the module is self-contained so that one import line is
 * all it takes.
 */
describe('FloatingWidgetModule', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, FloatingWidgetModule) as unknown[]) ?? [];

  it('exposes the public and the admin controller', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS)).toEqual(
      expect.arrayContaining([
        FloatingWidgetController,
        FloatingWidgetAdminController,
      ]),
    );
  });

  it('provides every guard its controllers declare', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        FloatingWidgetService,
        AuthAdminGuard,
        RolesGuard,
        RateLimitGuard,
      ]),
    );
  });

  it('imports audit, RBAC, geo-scope, countries and media', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([
        AdminActivityModule,
        AdminRoleModule,
        AdminScopeModule,
        CountriesModule,
        MediaModule,
      ]),
    );
  });

  it('stores sets in floating_widget_sets with a unique key and a unique sparse market', () => {
    expect(FLOATING_WIDGET_SET_COLLECTION).toBe('floating_widget_sets');
    expect(FloatingWidgetSetSchema.get('collection')).toBe(
      'floating_widget_sets',
    );
    const indexes = FloatingWidgetSetSchema.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        [
          { market: 1 },
          expect.objectContaining({ unique: true, sparse: true }),
        ],
      ]),
    );
    expect(FloatingWidgetSetSchema.path('key').options).toMatchObject({
      required: true,
      unique: true,
    });
  });

  it('imports DataAccessModule and switches FloatingWidgetPort and TransactionPort on DATA_STORE, failing closed without POSTGRES_POOL', async () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS) as Provider[];
    expect(metadata(MODULE_METADATA.IMPORTS)).toContain(DataAccessModule);
    expect(providers).toContain(MongoFloatingWidgetAdapter);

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
          { provide: getConnectionToken(), useValue: {} },
          { provide: getModelToken(FloatingWidgetSet.name), useValue: {} },
          MongoFloatingWidgetAdapter,
          findFactoryProvider(providers, FloatingWidgetPort),
          findFactoryProvider(providers, TransactionPort),
        ],
      }).compile();

    try {
      delete process.env.DATA_STORE;
      const mongoRef = await build(null);
      expect(mongoRef.get(FloatingWidgetPort)).toBeInstanceOf(
        MongoFloatingWidgetAdapter,
      );
      expect(mongoRef.get(TransactionPort)).toBeInstanceOf(
        MongoTransactionAdapter,
      );

      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL = VALID_POSTGRES_URL;
      const pgRef = await build(fakePool);
      expect(pgRef.get(FloatingWidgetPort)).toBeInstanceOf(
        PostgresFloatingWidgetAdapter,
      );
      expect(pgRef.get(TransactionPort)).toBeInstanceOf(
        PostgresTransactionAdapter,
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
