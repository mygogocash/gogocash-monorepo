import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { PdpaModule } from 'src/pdpa/pdpa.module';
import { SpendBankConnection } from 'src/spend-data/schemas/spend-bank-connection.schema';
import { SpendCategory } from 'src/spend-data/schemas/spend-category.schema';
import { SpendImportJob } from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWallet } from 'src/spend-data/schemas/spend-wallet.schema';

import { SpendDataErasureService } from './spend-data-erasure.service';
import { UserModule } from './user.module';

/**
 * #6834 step 2: the GoGoSpend module is gone, and with it the module that
 * used to supply account erasure's Spend purge. UserService takes the purge
 * @Optional() (the hand-built specs of the service do not provide it), so a
 * module graph that lost it would boot and then retry every due account
 * forever. Pin the wiring by metadata: compiling the real modules needs a
 * live MongoDB (the boot itself is shown by gogospend-removed.e2e-spec.ts).
 */
describe('GoGoSpend data wiring after the module removal (#6834)', () => {
  const metadata = (key: string, mod: object): unknown[] =>
    (Reflect.getMetadata(key, mod) as unknown[] | undefined) ?? [];

  /** The provider tokens of the dynamic modules a module imports. */
  const importedTokens = (mod: object): unknown[] =>
    metadata(MODULE_METADATA.IMPORTS, mod).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (provider) => provider.provide,
        ) ?? [],
    );

  it('UserModule provides the GoGoSpend erasure', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS, UserModule)).toContain(
      SpendDataErasureService,
    );
  });

  it.each([
    SpendImportJob.name,
    SpendTx.name,
    SpendWallet.name,
    SpendCategory.name,
    SpendBankConnection.name,
  ])('UserModule registers the %s model the erasure deletes from', (name) => {
    expect(importedTokens(UserModule)).toContain(getModelToken(name));
  });

  it.each([SpendWallet.name, SpendCategory.name, SpendTx.name])(
    'PdpaModule still registers the %s model the data export reads',
    (name) => {
      expect(importedTokens(PdpaModule)).toContain(getModelToken(name));
    },
  );
});
