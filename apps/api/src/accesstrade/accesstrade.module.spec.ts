import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import { AccesstradeModule } from './accesstrade.module';

/**
 * #4969 boot guard. AccesstradeService injects the activity log and Fee
 * Structure @Optional() for the Manual fee flag, so a dropped registration
 * would leave the flag silent on every AccessTrade resync.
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
});
