import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { BrandService } from './brand.service';
import { BrandController } from './brand.controller';
import { Brand, BrandSchema } from './schemas/brand.schema';
import { Offer, OfferSchema } from '../offer/schemas/offer.schema';
import { BrandRoute, BrandRouteSchema } from './schemas/brand-route.schema';
import {
  AffiliateProductImport,
  AffiliateProductImportSchema,
} from './schemas/affiliate-product-import.schema';
import {
  CatalogProduct,
  CatalogProductSchema,
} from '../catalog/schemas/catalog-product.schema';
import { FeeRate, FeeRateSchema } from '../withdraw/schemas/feeRate.schema';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { CatalogModule } from 'src/catalog/catalog.module';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';

/**
 * Brand parent collection + admin CRUD endpoints + customer variant resolver.
 * Imports the Offer model so the service can populate variants and mirror
 * visibility flags onto offer rows (denormalized for fast filtering).
 * FeeRate is read for Impact bulk commission_store = raw × (1 − system/100).
 */
@Module({
  imports: [
    CategoryIntegrityModule,
    AdminActivityModule,
    CatalogModule,
    AffiliateModule,
    AdminScopeModule,
    AdminRoleModule,
    MongooseModule.forFeature([
      { name: Brand.name, schema: BrandSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: BrandRoute.name, schema: BrandRouteSchema },
      {
        name: AffiliateProductImport.name,
        schema: AffiliateProductImportSchema,
      },
      { name: CatalogProduct.name, schema: CatalogProductSchema },
      { name: FeeRate.name, schema: FeeRateSchema },
    ]),
  ],
  controllers: [BrandController],
  providers: [BrandService, JwtService, AuthAdminGuard, RolesGuard],
  exports: [BrandService],
})
export class BrandModule {}
