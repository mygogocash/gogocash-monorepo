import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { DataAccessModule } from '../data-access/data-access.module';
import { createStorePortProvider } from '../data-access/postgres/store-provider';
import { AdminCountriesController } from './admin-countries.controller';
import { AdminCountriesWithRegionsController } from './admin-countries-with-regions.controller';
import { CountriesController } from './countries.controller';
import { MongoCountriesAdapter } from './countries.mongo.adapter';
import { CountriesPort } from './countries.port';
import { PostgresCountriesAdapter } from './countries.postgres.adapter';
import { CountriesService } from './countries.service';
import { CountryEntry, CountryEntrySchema } from './schemas/country.schema';

@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      { name: CountryEntry.name, schema: CountryEntrySchema },
    ]),
    AdminActivityModule,
    AdminScopeModule,
  ],
  controllers: [
    AdminCountriesController,
    AdminCountriesWithRegionsController,
    CountriesController,
  ],
  providers: [
    CountriesService,
    ...createStorePortProvider(
      CountriesPort,
      MongoCountriesAdapter,
      (pool) => new PostgresCountriesAdapter(pool),
    ),
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [CountriesService],
})
export class CountriesModule {}
