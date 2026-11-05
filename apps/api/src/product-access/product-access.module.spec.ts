import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AppChromeModule } from '../app-chrome/app-chrome.module';
import { User } from '../user/schemas/user.schema';
import { ProductAccessGate } from './product-access-gate';
import { ProductAccessModule } from './product-access.module';
import { ProductAccessSummaryService } from './product-access-summary.service';
import { ProductAccessService } from './product-access.service';
import { ProductAccess } from './schemas/product-access.schema';

/*
 * #4361: the module wiring the product reach needs. The controller takes the
 * scope service as @Optional(), so a module that stopped importing
 * AdminScopeModule would still boot and answer 403 to every admin; no unit
 * test of the controller or the service would notice. Hence these pins.
 */

const metadata = (key: string) =>
  (Reflect.getMetadata(key, ProductAccessModule) ?? []) as unknown[];

type Provided = { provide?: unknown };

describe('ProductAccessModule (#4361)', () => {
  it('imports AdminScopeModule, so the reach reads each admin scope instead of refusing everyone', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([AdminScopeModule]),
    );
  });

  it('imports AppChromeModule, so the reach reads the switches the admin panel shows', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([AppChromeModule]),
    );
  });

  it('provides the summary service beside the access service and the guards', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        ProductAccessService,
        ProductAccessSummaryService,
        AuthAdminGuard,
        RolesGuard,
      ]),
    );
  });

  it('still registers the users model the reach counts (PIN)', () => {
    const features = metadata(MODULE_METADATA.IMPORTS).find((entry) => {
      const providers = (entry as { providers?: unknown }).providers;
      return (
        Array.isArray(providers) &&
        providers.some(
          (provider: Provided) =>
            provider?.provide === getModelToken(ProductAccess.name),
        )
      );
    }) as { providers: Provided[] } | undefined;
    expect(features).toBeDefined();
    expect(features!.providers.map((provider) => provider.provide)).toEqual(
      expect.arrayContaining([
        getModelToken(ProductAccess.name),
        getModelToken(User.name),
      ]),
    );
  });

  it('exports the access service and the gate Spend and Compare call, nothing else (PIN, #4921)', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toEqual([
      ProductAccessService,
      ProductAccessGate,
    ]);
  });
});
