import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { AccesstradeModule } from './accesstrade.module';
import { AccesstradePort } from './accesstrade.port';
import { AccesstradeService } from './accesstrade.service';

/**
 * #4969 boot guard. AccesstradeService injects the activity log @Optional()
 * and the port adapter injects Fee Structure @Optional() for the Manual fee
 * flag, so a dropped registration would leave the flag silent on every
 * AccessTrade resync.
 */
describe('AccesstradeModule wiring (#4969)', () => {
  const imports = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, AccesstradeModule) as
      unknown[] | undefined) ?? [];

  it('imports the activity log', () => {
    expect(imports()).toEqual(expect.arrayContaining([AdminActivityModule]));
  });

  // #5438: the held-currency alert. @Optional() in AccesstradeService, so a
  // dropped import would leave the alert silent.
  it('imports the ops alerts', () => {
    expect(imports()).toEqual(expect.arrayContaining([OpsAlertModule]));
  });

  it('registers the FeeRate model', () => {
    const tokens = imports()
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);
    expect(tokens).toContain(getModelToken(FeeRate.name));
  });

  // #6398 Part 4: the adapter injects Offer and (@Optional()) FeeRate, and the
  // affiliate registry's AccesstradeAffiliateProvider reaches them through
  // the exported AccesstradeService, so the port stays private to this module.
  // The service still injects Deeplink until the tracking-link commit.
  it('provides the accesstrade port, registers the models its adapter injects, and exports the service', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AccesstradeModule) as
        { provide?: unknown }[] | undefined) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: AccesstradePort }),
      ]),
    );
    const tokens = imports()
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);
    expect(tokens).toEqual(
      expect.arrayContaining([
        getModelToken(Offer.name),
        getModelToken(Deeplink.name),
        getModelToken(FeeRate.name),
      ]),
    );
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, AccesstradeModule),
    ).toEqual([AccesstradeService]);
  });
});
