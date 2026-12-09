import { MODULE_METADATA } from '@nestjs/common/constants';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { CountriesModule } from 'src/countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import {
  MongoTransactionAdapter,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';

import { FlashSaleAdminController } from './flash-sale-admin.controller';
import { FlashSaleAdminService } from './flash-sale-admin.service';
import { FlashSaleController } from './flash-sale.controller';
import { FlashSaleModule } from './flash-sale.module';
import { MongoFlashSaleAdapter } from './flash-sale.mongo.adapter';
import { FlashSalePort } from './flash-sale.port';
import { PostgresFlashSaleAdapter } from './flash-sale.postgres.adapter';
import { FlashSaleService } from './flash-sale.service';
import {
  FLASH_SALE_CAMPAIGN_COLLECTION,
  FlashSaleCampaignRecordSchema,
} from './schemas/flash-sale-campaign.schema';
import {
  FLASH_SALE_MARKET_LOCK_COLLECTION,
  FlashSaleMarketLockSchema,
} from './schemas/flash-sale-market-lock.schema';

function metadata(key: string): unknown[] {
  return (Reflect.getMetadata(key, FlashSaleModule) as unknown[]) ?? [];
}

describe('FlashSaleModule', () => {
  it('exposes the public and the admin controller', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS)).toEqual(
      expect.arrayContaining([FlashSaleController, FlashSaleAdminController]),
    );
  });

  it('provides both services and the guards the admin controller declares', () => {
    // A controller that references a guard the module cannot construct fails
    // at BOOT, not in any unit test, hence the explicit assertion.
    const providers = metadata(MODULE_METADATA.PROVIDERS);
    expect(providers).toEqual(
      expect.arrayContaining([
        FlashSaleService,
        FlashSaleAdminService,
        MongoFlashSaleAdapter,
        MongoTransactionAdapter,
        AuthAdminGuard,
        RolesGuard,
      ]),
    );
    const findFactoryProvider = (token: unknown) =>
      providers.find(
        (
          entry,
        ): entry is {
          provide: unknown;
          useFactory: (...args: unknown[]) => unknown;
        } =>
          typeof entry === 'object' &&
          entry !== null &&
          'provide' in entry &&
          entry.provide === token &&
          'useFactory' in entry,
      );
    const portProvider = findFactoryProvider(FlashSalePort);
    const txProvider = findFactoryProvider(TransactionPort);
    expect(portProvider).toBeDefined();
    expect(txProvider).toBeDefined();
    const mongoStub = {} as MongoFlashSaleAdapter;
    const mongoTxStub = {} as MongoTransactionAdapter;
    const prevStore = process.env.DATA_STORE;
    const prevUrl = process.env.POSTGRES_URL;
    try {
      delete process.env.DATA_STORE;
      expect(portProvider?.useFactory(null, mongoStub)).toBe(mongoStub);
      expect(txProvider?.useFactory(null, mongoTxStub)).toBe(mongoTxStub);
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://test_user:test_password@db.example.test:5432/gogocash?sslmode=verify-full';
      expect(
        portProvider?.useFactory({ query: jest.fn() }, mongoStub),
      ).toBeInstanceOf(PostgresFlashSaleAdapter);
      expect(
        txProvider?.useFactory({ connect: jest.fn() }, mongoTxStub),
      ).toBeInstanceOf(DirectPgTransactionAdapter);
      expect(() => txProvider?.useFactory(null, mongoTxStub)).toThrow(
        POSTGRES_POOL_MISSING_MESSAGE,
      );
    } finally {
      if (prevStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = prevStore;
      if (prevUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = prevUrl;
    }
  });

  it('imports what the admin path needs: audit, market registry, geo scope, custom roles', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([
        AdminActivityModule,
        CountriesModule,
        DataAccessModule,
        AdminScopeModule,
        AdminRoleModule,
      ]),
    );
  });
});

describe('flash_sale_campaigns schema', () => {
  it('uses its own collection', () => {
    expect(FLASH_SALE_CAMPAIGN_COLLECTION).toBe('flash_sale_campaigns');
    expect(FlashSaleCampaignRecordSchema.get('collection')).toBe(
      'flash_sale_campaigns',
    );
  });

  it('indexes the public read (market, enabled, window)', () => {
    const indexes = FlashSaleCampaignRecordSchema.indexes().map(
      ([fields]) => fields,
    );
    expect(indexes).toContainEqual({
      market: 1,
      enabled: 1,
      starts_at: 1,
      ends_at: 1,
    });
  });

  it('stores windows as instants and refs as ObjectIds', () => {
    expect(FlashSaleCampaignRecordSchema.path('starts_at').instance).toBe(
      'Date',
    );
    expect(FlashSaleCampaignRecordSchema.path('ends_at').instance).toBe('Date');
    expect(
      FlashSaleCampaignRecordSchema.path('items.ref_id')?.instance ??
        (
          FlashSaleCampaignRecordSchema.path('items') as unknown as {
            schema: { path: (p: string) => { instance: string } };
          }
        ).schema.path('ref_id').instance,
    ).toBe('ObjectId');
  });
});

describe('flash_sale_market_locks schema', () => {
  it('uses its own collection, keyed by the market code', () => {
    expect(FLASH_SALE_MARKET_LOCK_COLLECTION).toBe('flash_sale_market_locks');
    expect(FlashSaleMarketLockSchema.get('collection')).toBe(
      'flash_sale_market_locks',
    );
    expect(FlashSaleMarketLockSchema.path('_id').instance).toBe('String');
    expect(FlashSaleMarketLockSchema.path('rev').instance).toBe('Number');
  });
});
