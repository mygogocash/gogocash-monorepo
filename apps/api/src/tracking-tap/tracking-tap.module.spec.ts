import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { AffiliateModule } from 'src/affiliate/affiliate.module';
import { GototrackModule } from 'src/gototrack/gototrack.module';
import { InvolveModule } from 'src/involve/involve.module';
import { SponsorModule } from 'src/sponsor/sponsor.module';
import { PdpaModule } from 'src/pdpa/pdpa.module';
import { UserModule } from 'src/user/user.module';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TrackingTap } from './schemas/tracking-tap.schema';
import { TrackingTapMemberDataService } from './tracking-tap-member-data.service';
import { TrackingTapModule } from './tracking-tap.module';
import { TrackingTapService } from './tracking-tap.service';

/**
 * #2873 — every tap path injects TrackingTapService with @Optional(), so a
 * missing import would silently record nothing. Pin the wiring by metadata
 * (compiling the real modules needs a live Mongo connection).
 */
describe('TrackingTapModule wiring (#2873)', () => {
  const imports = (mod: unknown): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as
      unknown[] | undefined) ?? [];

  it.each([
    ['InvolveModule', InvolveModule],
    ['AffiliateModule', AffiliateModule],
    ['GototrackModule', GototrackModule],
    ['SponsorModule', SponsorModule],
    // PDPA: account erasure and the member's data export read the tap rows.
    ['UserModule', UserModule],
    ['PdpaModule', PdpaModule],
  ])('%s imports TrackingTapModule', (_name, mod) => {
    expect(imports(mod)).toContain(TrackingTapModule);
  });

  it('registers both models it injects and exports the service', () => {
    const tokens = imports(TrackingTapModule).flatMap(
      (imported) =>
        (imported as { providers?: { provide?: unknown }[] })?.providers?.map(
          (p) => p.provide,
        ) ?? [],
    );
    expect(tokens).toEqual(
      expect.arrayContaining([
        getModelToken(TrackingTap.name),
        getModelToken(Offer.name),
      ]),
    );
    const exported = Reflect.getMetadata(
      MODULE_METADATA.EXPORTS,
      TrackingTapModule,
    ) as unknown[];
    expect(exported).toContain(TrackingTapService);
    expect(exported).toContain(TrackingTapMemberDataService);
  });
});
