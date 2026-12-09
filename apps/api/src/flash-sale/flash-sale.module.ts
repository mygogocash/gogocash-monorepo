import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { CountriesModule } from 'src/countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { Coupon, CouponSchema } from 'src/offer/schemas/coupon.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

import { FlashSaleAdminController } from './flash-sale-admin.controller';
import { FlashSaleAdminService } from './flash-sale-admin.service';
import { MongoFlashSaleAdapter } from './flash-sale.mongo.adapter';
import { FlashSalePort } from './flash-sale.port';
import { PostgresFlashSaleAdapter } from './flash-sale.postgres.adapter';
import { FlashSaleController } from './flash-sale.controller';
import { FlashSaleService } from './flash-sale.service';
import {
  FlashSaleCampaignRecord,
  FlashSaleCampaignRecordSchema,
} from './schemas/flash-sale-campaign.schema';
import {
  FlashSaleMarketLock,
  FlashSaleMarketLockSchema,
} from './schemas/flash-sale-market-lock.schema';

/**
 * Flash Sale (plan D10): the public read behind the v2 Home pinned bar and
 * the `/flash-sale` page, plus the Banner › Flash Sale admin CRUD.
 *
 * Self-contained: reads `coupons`, `offers` and `brands` (card media) through
 * its own model registrations rather than importing OfferModule, so it adds
 * no dependency edge onto the catalogue module. Server kill switch:
 * `FLASH_SALE_ENABLED`.
 */
@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      {
        name: FlashSaleCampaignRecord.name,
        schema: FlashSaleCampaignRecordSchema,
      },
      { name: Coupon.name, schema: CouponSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Brand.name, schema: BrandSchema },
      // Serialises enabled admin saves per market (overlap check).
      { name: FlashSaleMarketLock.name, schema: FlashSaleMarketLockSchema },
    ]),
    AdminActivityModule,
    // RolesGuard resolves custom-role permissions (banner:view / banner:manage)
    // through AdminRoleService when it is injectable.
    AdminRoleModule,
    AdminScopeModule,
    CountriesModule,
  ],
  controllers: [FlashSaleController, FlashSaleAdminController],
  // AuthAdminGuard and RolesGuard are declared on the admin controller, so
  // this module must be able to construct them.
  providers: [
    FlashSaleService,
    FlashSaleAdminService,
    ...createStorePortProvider(
      FlashSalePort,
      MongoFlashSaleAdapter,
      (pool) => new PostgresFlashSaleAdapter(pool),
    ),
    ...createStorePortProvider(
      TransactionPort,
      MongoTransactionAdapter,
      (pool) => new DirectPgTransactionAdapter(pool),
    ),
    AuthAdminGuard,
    RolesGuard,
  ],
})
export class FlashSaleModule {}
