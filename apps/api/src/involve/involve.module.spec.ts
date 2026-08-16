import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Deeplink } from './schemas/deeplink.schema';
import { InvolveModule } from './involve.module';

/**
 * Boot guard for the models `ConversionIngestService` injects NON-optionally.
 *
 * A missing `forFeature` entry does not fail a unit test — every spec in this
 * directory constructs the service by hand. It fails at Nest bootstrap with
 * UnknownDependenciesException, which in this repo means a Railway health
 * check that never goes green. `User` was added for the #1890 market stamp and
 * is the newest way to get that wrong.
 *
 * Metadata inspection rather than `Test.createTestingModule({ imports: [
 * InvolveModule] })` on purpose: compiling the real module drags in the quest
 * engine, notifications and a live Mongoose connection, which is a slow test
 * that fails for reasons unrelated to wiring.
 */
describe('InvolveModule wiring', () => {
  const registeredModelTokens = (): unknown[] =>
    (
      (Reflect.getMetadata(MODULE_METADATA.IMPORTS, InvolveModule) as
        unknown[] | undefined) ?? []
    )
      .flatMap(
        (imported) =>
          (imported as { providers?: { provide?: unknown }[] })?.providers ??
          [],
      )
      .map((provider) => provider?.provide);

  it.each([
    ['Conversion', Conversion.name],
    ['Offer', Offer.name],
    ['Deeplink', Deeplink.name],
    // #1890 — the market stamp reads `users.market` at ingest. Required, not
    // @Optional(): an unwired optional model would make the stamp silently
    // stop, and the symptom is an empty `?market=VN` ledger that reads as "no
    // earnings yet".
    ['User', User.name],
  ])(
    'registers the %s model, which ConversionIngestService injects non-optionally',
    (_label, modelName) => {
      expect(registeredModelTokens()).toContain(getModelToken(modelName));
    },
  );
});
