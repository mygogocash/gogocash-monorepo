import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { LegalDocument } from '../legal-documents/schemas/legal-document.schema';
import { User } from '../user/schemas/user.schema';
import { FeeRate } from '../withdraw/schemas/feeRate.schema';
import { Withdraw } from '../withdraw/schemas/withdraw.schema';
import { MarketAvailabilityModule } from './market-availability.module';
import { MarketAvailabilityService } from './market-availability.service';
import { MarketsSummaryService } from './markets-summary.service';
import { MarketAvailabilityEntry } from './schemas/market-availability.schema';

/*
 * #4361: the module wiring the market counts need. The controller takes the
 * scope service as @Optional(), so a module that stopped importing
 * AdminScopeModule would still boot and answer 403 to every admin; no unit
 * test of the controller or the service would notice. Hence these pins.
 */

const metadata = (key: string) =>
  (Reflect.getMetadata(key, MarketAvailabilityModule) ?? []) as unknown[];

type Provided = { provide?: unknown };

describe('MarketAvailabilityModule (#4361)', () => {
  it('imports AdminScopeModule, so the counts read each admin scope instead of refusing everyone', () => {
    expect(metadata(MODULE_METADATA.IMPORTS)).toEqual(
      expect.arrayContaining([AdminScopeModule]),
    );
  });

  it('provides the summary service beside the availability service and the guards', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        MarketAvailabilityService,
        MarketsSummaryService,
        AuthAdminGuard,
        RolesGuard,
      ]),
    );
  });

  it('registers the users and withdrawals models it counts, beside its own three', () => {
    const features = metadata(MODULE_METADATA.IMPORTS).find((entry) => {
      const providers = (entry as { providers?: unknown }).providers;
      return (
        Array.isArray(providers) &&
        providers.some(
          (provider: Provided) =>
            provider?.provide === getModelToken(MarketAvailabilityEntry.name),
        )
      );
    }) as { providers: Provided[] } | undefined;
    expect(features).toBeDefined();
    expect(features!.providers.map((provider) => provider.provide)).toEqual(
      expect.arrayContaining([
        getModelToken(MarketAvailabilityEntry.name),
        getModelToken(FeeRate.name),
        getModelToken(LegalDocument.name),
        getModelToken(User.name),
        getModelToken(Withdraw.name),
      ]),
    );
  });

  it('still exports only the availability service (PIN)', () => {
    expect(metadata(MODULE_METADATA.EXPORTS)).toEqual([
      MarketAvailabilityService,
    ]);
  });
});
