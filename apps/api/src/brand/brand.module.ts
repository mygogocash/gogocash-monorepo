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
import {
  BrandTermsVersion,
  BrandTermsVersionSchema,
} from '../withdraw/schemas/brand-terms-version.schema';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { CatalogModule } from 'src/catalog/catalog.module';
import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  BrandGrouping,
  BrandGroupingSchema,
} from 'src/admin/brand-grouping/brand-grouping.schema';
import { ProgrammeRulesModule } from '../programme-rules/programme-rules.module';
import { Category, CategorySchema } from '../offer/schemas/category.schema';
import { CountriesModule } from '../countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { BrandCountriesService } from './brand-countries.service';
import { BRAND_COUNTRIES_PORT_PROVIDER } from './brand-countries.mongo.adapter';
import { BrandReadModule } from './brand-read.module';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { BrandWritePort } from './brand-write.port';
import { PostgresBrandWriteAdapter } from './brand-write.postgres.adapter';
import { BRAND_ROUTES_PORT_PROVIDER } from './brand-routes.mongo.adapter';
import { BRAND_OPS_PORT_PROVIDER } from './brand-ops.mongo.adapter';
import { BrandCategoryResolver } from './brand-category-resolver';
import { BRAND_CATEGORY_LIST_PORT_PROVIDER } from './brand-category-list.mongo.adapter';

/**
 * Brand parent collection + admin CRUD endpoints + customer variant resolver.
 * Imports the Offer model so the service can populate variants and mirror
 * visibility flags onto offer rows (denormalized for fast filtering).
 * FeeRate is read for Impact bulk commission_store = raw × (1 − system/100).
 */
@Module({
  imports: [
    DataAccessModule,
    BrandReadModule,
    CategoryIntegrityModule,
    // #3130 slice D: the go-live gate reads programme rules records.
    ProgrammeRulesModule,
    AdminActivityModule,
    CatalogModule,
    AffiliateModule,
    AdminScopeModule,
    AdminRoleModule,
    // #4365: a brand's country list is checked against the country registry.
    CountriesModule,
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
      // #3106: a Max cap or member rate save appends a terms version.
      { name: BrandTermsVersion.name, schema: BrandTermsVersionSchema },
      // Read-only here (#2875): deleting a brand that an active grouping
      // made is refused until the grouping is undone.
      { name: BrandGrouping.name, schema: BrandGroupingSchema },
      // Read-only here (#4365): Create brand takes categories from the list.
      { name: Category.name, schema: CategorySchema },
    ]),
  ],
  controllers: [BrandController],
  providers: [
    BrandService,
    ...createStorePortProvider(
      BrandWritePort,
      MongoBrandWriteAdapter,
      (pool) => new PostgresBrandWriteAdapter(pool),
    ),
    // #6464 Part 8: the route write path, on MongoDB.
    BRAND_ROUTES_PORT_PROVIDER,
    // Wave 4D-2: remaining store reads and writes owned by BrandService.
    BRAND_OPS_PORT_PROVIDER,
    // #4365: the brand country list, the shop slug check and the category
    // check, kept out of brand.service.ts.
    BrandCountriesService,
    // #6464 Part 3: the brand countries port, on MongoDB.
    BRAND_COUNTRIES_PORT_PROVIDER,
    BrandCategoryResolver,
    // #6464 Part 2: the category list the resolver checks, on MongoDB.
    BRAND_CATEGORY_LIST_PORT_PROVIDER,
    JwtService,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [BrandService],
})
export class BrandModule {}
