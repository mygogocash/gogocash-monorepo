import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';

import { GototrackModule } from './gototrack.module';
import { GototrackPort } from './gototrack.port';
import { GototrackService } from './gototrack.service';
import { GototrackActivationEvent } from './schemas/gototrack-activation-event.schema';
import { GototrackDetectionEvent } from './schemas/gototrack-detection-event.schema';
import { GototrackMerchant } from './schemas/gototrack-merchant.schema';
import { GototrackScreenshotJob } from './schemas/gototrack-screenshot-job.schema';
import { GototrackUserSettings } from './schemas/gototrack-user-settings.schema';

describe('GototrackModule wiring (#6398 Part 6)', () => {
  const imports = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, GototrackModule) as
      unknown[] | undefined) ?? [];

  it('provides the gototrack port and exports the service', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, GototrackModule) as
        { provide?: unknown }[] | undefined) ?? [];
    expect(providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provide: GototrackPort }),
      ]),
    );
    expect(
      Reflect.getMetadata(MODULE_METADATA.EXPORTS, GototrackModule),
    ).toEqual(expect.arrayContaining([GototrackService]));
  });

  it('registers every model the port adapter injects, not the service', () => {
    const tokens = imports()
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);
    for (const model of [
      Offer.name,
      GototrackMerchant.name,
      GototrackDetectionEvent.name,
      GototrackActivationEvent.name,
      GototrackScreenshotJob.name,
      GototrackUserSettings.name,
    ]) {
      expect(tokens).toContain(getModelToken(model));
    }
  });
});
