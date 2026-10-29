import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminModule } from 'src/admin/admin.module';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import { User } from 'src/user/schemas/user.schema';
import { GoGoPassBillingLedgerDataModule } from './gogopass-billing-ledger-data.module';
import { GoGoPassBillingMemberDataService } from './gogopass-billing-member-data.service';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';

/**
 * #4069: the PDPA gather takes the billing reader @Optional(), so a missing
 * import would silently drop the member's billing rows from their export,
 * and MemberActivityService needs it to boot. Pin the wiring by metadata
 * (compiling the real modules needs a live Mongo connection).
 */
describe('GoGoPassBillingLedgerDataModule wiring (#4069)', () => {
  const imports = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as
      unknown[] | undefined) ?? [];

  it.each([
    ['AdminModule', AdminModule],
    ['PdpaModule', PdpaModule],
  ])('%s imports GoGoPassBillingLedgerDataModule', (_name, mod) => {
    expect(imports(mod)).toContain(GoGoPassBillingLedgerDataModule);
  });

  it('registers both models the reader injects and exports the reader', () => {
    const tokens = imports(GoGoPassBillingLedgerDataModule).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );
    expect(tokens).toEqual(
      expect.arrayContaining([
        getModelToken(GoGoPassBillingEvent.name),
        getModelToken(User.name),
      ]),
    );
    expect(
      Reflect.getMetadata(
        MODULE_METADATA.EXPORTS,
        GoGoPassBillingLedgerDataModule,
      ),
    ).toContain(GoGoPassBillingMemberDataService);
  });
});
