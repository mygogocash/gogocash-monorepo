import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { CountriesModule } from 'src/countries/countries.module';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { MediaModule } from 'src/media/media.module';

import { AppOpenPopupAdminController } from './app-open-popup-admin.controller';
import { AppOpenPopupController } from './app-open-popup.controller';
import { MongoAppOpenPopupAdapter } from './app-open-popup.mongo.adapter';
import { AppOpenPopupPort } from './app-open-popup.port';
import { PostgresAppOpenPopupAdapter } from './app-open-popup.postgres.adapter';
import { AppOpenPopupService } from './app-open-popup.service';
import {
  AppOpenPopupSet,
  AppOpenPopupSetSchema,
} from './schemas/app-open-popup.schema';

@Module({
  imports: [
    // MediaModule brings StoredMediaService (R2 upload + optimiser + archive)
    // so popup artwork travels the exact same path as banner artwork.
    AdminRoleModule,
    AdminScopeModule,
    AdminActivityModule,
    CountriesModule,
    DataAccessModule,
    MediaModule,
    MongooseModule.forFeature([
      { name: AppOpenPopupSet.name, schema: AppOpenPopupSetSchema },
    ]),
  ],
  controllers: [AppOpenPopupController, AppOpenPopupAdminController],
  // JwtService is AuthAdminGuard's dependency; both guards are declared on the
  // admin controller, so this module must be able to construct them.
  providers: [
    AppOpenPopupService,
    ...createStorePortProvider(
      AppOpenPopupPort,
      MongoAppOpenPopupAdapter,
      (pool) => new PostgresAppOpenPopupAdapter(pool),
    ),
    AuthAdminGuard,
    RolesGuard,
    JwtService,
  ],
})
export class AppOpenPopupModule {}
