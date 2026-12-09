import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import {
  BrandRoute,
  BrandRouteSchema,
} from 'src/brand/schemas/brand-route.schema';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { CategoryIntegrityModule } from 'src/policy/category-integrity.module';

import { AdminActivityModule } from '../activity/admin-activity.module';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { RolesGuard } from '../roles.guard';
import { AdminScopeModule } from '../scope/admin-scope.module';
import { BrandGroupingController } from './brand-grouping.controller';
import { BRAND_GROUPING_PORT_PROVIDER } from './brand-grouping.mongo.adapter';
import { BrandGrouping, BrandGroupingSchema } from './brand-grouping.schema';
import { BrandGroupingService } from './brand-grouping.service';
import { BrandJoinController } from './brand-join.controller';
import { BRAND_JOIN_PORT_PROVIDER } from './brand-join.mongo.adapter';
import { BrandJoin, BrandJoinSchema } from './brand-join.schema';
import { BrandJoinService } from './brand-join.service';

/**
 * Admin tool to group links into a brand, with preview and undo (#2875),
 * and Create brand's one join of a partner link with Undo (#5486 slice C),
 * which shares grouping's write unit. Self-contained: its own controllers,
 * services and guards. Re-declaring Offer / Brand / BrandRoute here yields
 * the same connection-bound models the owning modules use. The grouping
 * service reads and writes them through `BrandGroupingPort` (#6402 Part 37)
 * and the brand join through `BrandJoinPort` (Part 38); neither service
 * injects a model.
 */
@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    AdminActivityModule,
    AdminRoleModule,
    AdminScopeModule,
    CategoryIntegrityModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Brand.name, schema: BrandSchema },
      { name: BrandRoute.name, schema: BrandRouteSchema },
      { name: BrandGrouping.name, schema: BrandGroupingSchema },
      { name: BrandJoin.name, schema: BrandJoinSchema },
    ]),
  ],
  controllers: [BrandGroupingController, BrandJoinController],
  providers: [
    BRAND_GROUPING_PORT_PROVIDER,
    BRAND_JOIN_PORT_PROVIDER,
    BrandGroupingService,
    BrandJoinService,
    AuthAdminGuard,
    RolesGuard,
  ],
})
export class BrandGroupingModule {}
