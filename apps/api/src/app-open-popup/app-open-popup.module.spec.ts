import { MODULE_METADATA } from '@nestjs/common/constants';

import { AppModule } from 'src/app.module';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';

import { AppOpenPopupAdminController } from './app-open-popup-admin.controller';
import { AppOpenPopupController } from './app-open-popup.controller';
import { AppOpenPopupModule } from './app-open-popup.module';
import { AppOpenPopupService } from './app-open-popup.service';

describe('AppOpenPopupModule', () => {
  it('exposes both the public and the admin controller', () => {
    const controllers =
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AppOpenPopupModule) ??
      [];
    expect(controllers).toEqual(
      expect.arrayContaining([
        AppOpenPopupController,
        AppOpenPopupAdminController,
      ]),
    );
  });

  it('provides the guards the admin controller declares', () => {
    // AuthAdminGuard injects JwtService and the Mongo connection; a controller
    // referencing a guard the module never provides fails at BOOT, not in any
    // unit test — hence the explicit assertion.
    const providers =
      Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AppOpenPopupModule) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([AppOpenPopupService, AuthAdminGuard, RolesGuard]),
    );
  });

  it('is registered on the root AppModule', () => {
    // Without this the routes simply do not exist, and every unit test above
    // still passes.
    const imports =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) ?? [];
    expect(imports).toEqual(expect.arrayContaining([AppOpenPopupModule]));
  });
});
