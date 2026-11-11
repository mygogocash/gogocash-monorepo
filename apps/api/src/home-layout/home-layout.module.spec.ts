import { MODULE_METADATA } from '@nestjs/common/constants';

import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { HomeLayoutModule } from './home-layout.module';

/*
 * #5650: the admin controller takes the scope service as @Optional() and
 * answers 403 without it, so a module that stopped importing
 * AdminScopeModule would still boot and refuse every admin's change; no unit
 * test of the controller or the service would notice. Hence this pin.
 */
describe('HomeLayoutModule (#5650)', () => {
  it('imports AdminScopeModule, so a change reads the admin’s countries instead of refusing everyone', () => {
    const imports = (Reflect.getMetadata(
      MODULE_METADATA.IMPORTS,
      HomeLayoutModule,
    ) ?? []) as unknown[];

    expect(imports).toEqual(expect.arrayContaining([AdminScopeModule]));
  });
});
