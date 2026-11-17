import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { PartnerFeedBaseline } from 'src/affiliate/schemas/partner-feed-baseline.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { OptimiseModule } from './optimise.module';
import { OptimisePort } from './optimise.port';

/**
 * #3112 S1 boot guard. The port adapter injects the short-list guard's
 * baseline @Optional(), and OptimiseService injects the audit trail and
 * the ops alerts @Optional(), so a dropped registration would fail
 * silently: without the baseline the guard fails closed and the Optimise
 * sync never hides a dropped programme again.
 */
describe('OptimiseModule wiring', () => {
  const imports = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, OptimiseModule) as
      unknown[] | undefined) ?? [];

  it('registers the PartnerFeedBaseline model', () => {
    const tokens = imports()
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);
    expect(tokens).toContain(getModelToken(PartnerFeedBaseline.name));
  });

  it('imports the audit trail and the ops alerts', () => {
    expect(imports()).toEqual(
      expect.arrayContaining([AdminActivityModule, OpsAlertModule]),
    );
  });

  // #4969: the Manual fee flag reads Fee Structure's fee. The port adapter
  // injects it @Optional(), so without the model the flag would stay silent.
  it('registers the FeeRate model for the Manual fee flag', () => {
    const tokens = imports()
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);
    expect(tokens).toContain(getModelToken(FeeRate.name));
  });

  it('provides the optimise port', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, OptimiseModule) as
        { provide?: unknown }[] | undefined) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: OptimisePort }),
      ]),
    );
  });
});
