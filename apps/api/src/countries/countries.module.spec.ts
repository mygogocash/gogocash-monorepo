import { MODULE_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AdminRegion } from '../admin/scope/admin-region.schema';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import {
  COUNTRIES_PORT_PROVIDER,
  MongoCountriesAdapter,
} from './countries.mongo.adapter';
import { CountriesModule } from './countries.module';
import { CountriesPort } from './countries.port';
import { CountriesService } from './countries.service';
import { CountryEntry } from './schemas/country.schema';

/*
 * #5650: the create takes the scope service as @Optional() and answers 403
 * without it, so a module that stopped importing AdminScopeModule would
 * still boot and refuse head office too; no unit test of the controller or
 * the service would notice. Hence this pin.
 */
describe('CountriesModule (#5650)', () => {
  it('imports AdminScopeModule, so adding a country reads the admin’s scope instead of refusing everyone', () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      CountriesModule,
    ) ?? []) as unknown[];

    expect(imports).toEqual(expect.arrayContaining([AdminScopeModule]));
  });

  it('takes the admin region model in its own adapter, and the service holds no model (#6395)', () => {
    expect(COUNTRIES_PORT_PROVIDER).toEqual({
      provide: CountriesPort,
      useClass: MongoCountriesAdapter,
    });
    expect(
      Reflect.getMetadata(PARAMTYPES_METADATA, CountriesService) as unknown[],
    ).toEqual([CountriesPort, AdminActivityService]);
    expect(
      Reflect.getMetadata('self:paramtypes', CountriesService),
    ).toBeUndefined();
    // The adapter takes the registry model, then AdminRegion, which the
    // imported AdminScopeModule exports.
    expect(
      Reflect.getMetadata('self:paramtypes', MongoCountriesAdapter),
    ).toEqual([
      { index: 1, param: getModelToken(AdminRegion.name) },
      { index: 0, param: getModelToken(CountryEntry.name) },
    ]);
  });
});
