import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from '../data-access/data-access.module';
import { createStorePortProvider } from '../data-access/postgres/store-provider';
import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { CountriesModule } from '../countries/countries.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AdminAppChromeController } from './admin-app-chrome.controller';
import { AppChromeController } from './app-chrome.controller';
import { MongoAppChromeAdapter } from './app-chrome.mongo.adapter';
import { AppChromePort } from './app-chrome.port';
import { PostgresAppChromeAdapter } from './app-chrome.postgres.adapter';
import { AppChromeService } from './app-chrome.service';
import {
  AppChromeEntry,
  AppChromeEntrySchema,
} from './schemas/app-chrome.schema';

/**
 * Two controllers, one service: the admin surface that writes the overlay
 * and the unauthenticated surface every client reads at startup. They are
 * separate controllers because their authorization differs absolutely —
 * one is behind superadmin, the other must be reachable before anyone can
 * sign in.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      { name: AppChromeEntry.name, schema: AppChromeEntrySchema },
    ]),
    AdminActivityModule,
    // #5650: the admin controller reads each admin's countries from it.
    AdminScopeModule,
    CountriesModule,
    DataAccessModule,
  ],
  controllers: [AdminAppChromeController, AppChromeController],
  providers: [
    AppChromeService,
    ...createStorePortProvider(
      AppChromePort,
      MongoAppChromeAdapter,
      (pool) => new PostgresAppChromeAdapter(pool),
    ),
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [AppChromeService],
})
export class AppChromeModule {}
