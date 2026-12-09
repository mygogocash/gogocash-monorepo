import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AppChromeModule } from '../app-chrome/app-chrome.module';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { OptionalFirebaseAuthGuard } from '../auth/optional-firebase-auth.guard';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { DataAccessModule } from '../data-access/data-access.module';
import { createStorePortProvider } from '../data-access/postgres/store-provider';
import { User, UserSchema } from '../user/schemas/user.schema';
import { UserDataModule } from '../user/user-data.module';

import { AdminProductAccessController } from './admin-product-access.controller';
import { ProductAccessGate } from './product-access-gate';
import { ProductAccessMeController } from './product-access-me.controller';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { MongoProductAccessAdapter } from './product-access.mongo.adapter';
import { ProductAccessPort } from './product-access.port';
import { PostgresProductAccessAdapter } from './product-access.postgres.adapter';
import { ProductAccessService } from './product-access.service';
import {
  ProductAccessGrant,
  ProductAccessGrantSchema,
} from './schemas/product-access-grant.schema';
import {
  ProductAccess,
  ProductAccessSchema,
} from './schemas/product-access.schema';

@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    // The users model is read only by MongoProductAccessAdapter, for the
    // module's member reads (#6396 Part 10).
    MongooseModule.forFeature([
      { name: ProductAccess.name, schema: ProductAccessSchema },
      { name: ProductAccessGrant.name, schema: ProductAccessGrantSchema },
      { name: User.name, schema: UserSchema },
    ]),
    // The admin's countries and the app menu switches, for the reach the
    // Product access confirm shows (#4361).
    AdminScopeModule,
    AppChromeModule,
    // The gate's member market read. The summary counts users through
    // ProductAccessPort.
    UserDataModule,
    // #4703: the grants list writes an admin access-log entry per read.
    AdminActivityModule,
  ],
  controllers: [AdminProductAccessController, ProductAccessMeController],
  providers: [
    ...createStorePortProvider(
      ProductAccessPort,
      MongoProductAccessAdapter,
      (pool) => new PostgresProductAccessAdapter(pool),
    ),
    ProductAccessService,
    // #4921: who (product access) and where (the country's app menu
    // switch), the one check Spend and Compare call.
    ProductAccessGate,
    ProductAccessSummaryService,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
    FirebaseAuthGuard,
    OptionalFirebaseAuthGuard,
  ],
  exports: [ProductAccessService, ProductAccessGate],
})
export class ProductAccessModule {}
