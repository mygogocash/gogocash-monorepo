import { MODULE_METADATA } from '@nestjs/common/constants';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { CountriesModule } from 'src/countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';

import { FlashSaleAdminController } from './flash-sale-admin.controller';
import { FlashSaleAdminService } from './flash-sale-admin.service';
import { FlashSaleController } from './flash-sale.controller';
import { FlashSaleModule } from './flash-sale.module';
import { FLASH_SALE_PORT_PROVIDER } from './flash-sale.mongo.adapter';
import { FlashSalePort } from './flash-sale.port';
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
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        FlashSaleService,
        FlashSaleAdminService,
        FLASH_SALE_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        AuthAdminGuard,
        RolesGuard,
      ]),
    );
    expect(
      'provide' in FLASH_SALE_PORT_PROVIDER && FLASH_SALE_PORT_PROVIDER.provide,
    ).toBe(FlashSalePort);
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
