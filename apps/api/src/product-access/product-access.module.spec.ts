import { readFileSync } from 'node:fs';
import path from 'node:path';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AppChromeModule } from '../app-chrome/app-chrome.module';
import { AppChromeService } from '../app-chrome/app-chrome.service';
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

  it('does not build the summary service without ProductAccessPort (#6396 Part 10)', async () => {
    await expect(
      Test.createTestingModule({
        providers: [
          ProductAccessSummaryService,
          { provide: AppChromeService, useValue: {} },
        ],
      }).compile(),
    ).rejects.toThrow(/ProductAccessPort/);
  });

  /**
   * #6396 Part 10 removed the folder's last named exceptions (the two
   * services' `User` models), so nothing else fails if the folder leaves the
   * data-access layer's lint list. Read as the stage-1 audit reads the list
   * (`audit/stage-1-modules.ts`).
   */
  it("lists product-access on the data-access layer's lint list, with no named exception", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('product-access');
    expect(lint).toContain('EXCEPTIONS = Object.freeze([');
    expect([...lint.matchAll(/file: 'product-access\//g)]).toEqual([]);
  });

  it('exports the access service and the gate Spend and Compare call, nothing else (PIN, #4921)', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toEqual([
      ProductAccessService,
      ProductAccessGate,
    ]);
  });
});
