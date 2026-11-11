import { MODULE_METADATA } from '@nestjs/common/constants';

import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { CountriesModule } from './countries.module';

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
});
