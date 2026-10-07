import { MODULE_METADATA } from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { NotificationModule } from 'src/notification/notification.module';
import { Offer } from 'src/offer/schemas/offer.schema';
import { OpsAlertModule } from 'src/ops-alert/ops-alert.module';
import { User } from 'src/user/schemas/user.schema';
import { Deeplink } from './schemas/deeplink.schema';
import { AdminActivityModule } from 'src/admin/activity/admin-activity.module';
import { SponsorAttributionModule } from 'src/sponsor/sponsor-attribution.module';
import { RejectionReasonModule } from 'src/rejection-reason/rejection-reason.module';
import { InvolveModule } from './involve.module';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { InvolveReportingService } from './involve-reporting.service';
import { InvolveController } from './involve.controller';
import { InvolveTrackingLivenessRun } from './schemas/involve-tracking-liveness-run.schema';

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
    ['InvolveTrackingLivenessRun', InvolveTrackingLivenessRun.name],
  ])(
    'registers the %s model, which ConversionIngestService injects non-optionally',
    (_label, modelName) => {
      expect(registeredModelTokens()).toContain(getModelToken(modelName));
    },
  );

  const importedModules = (): unknown[] =>
    (Reflect.getMetadata(MODULE_METADATA.IMPORTS, InvolveModule) as
      unknown[] | undefined) ?? [];

  // These providers are injected @Optional() into ConversionIngestService, so a
  // dropped import fails SILENTLY at runtime — no boot error, the feature just
  // stops. This assertion is the loud failure the injection style gives up.
  it.each([
    // cashback.tracked postback email
    ['NotificationModule', NotificationModule],
    // The tracking-hop hidden-shop alert (`involve.service.ts`,
    // `involve-tracking-liveness.service.ts`). #1874's attributed-quarantine
    // alert used to depend on this too; it now lives in the daily on-hold
    // digest inside OpsAlertModule itself, but the import stays load-bearing
    // for the hop alert.
    ['OpsAlertModule', OpsAlertModule],
    // #2464 — confirmed-CPA observer. Leaf module only (not SponsorModule) so
    // Involve→Sponsor→Affiliate→Optimise cannot TDZ at module load.
    ['SponsorAttributionModule', SponsorAttributionModule],
    // #3131 — rejection reason stamp. Optional on ConversionIngestService.
    ['RejectionReasonModule', RejectionReasonModule],
  ])('imports %s for an @Optional() ingest dependency', (_label, module) => {
    expect(importedModules()).toContain(module);
  });

  it('imports AdminActivityModule for tracking liveness mutation audit', () => {
    expect(importedModules()).toContain(AdminActivityModule);
  });

  it('registers InvolveMintQuotaService so a dropped provider cannot silently skip #2258', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(InvolveMintQuotaService);
  });

  // InvolveController injects InvolveReportingService non-optionally for
  // GET /involve/checkOfferDuplicate and POST /involve/conversion-all, so a
  // dropped provider or model is a boot failure, not a degraded route.
  it('registers InvolveReportingService, which InvolveController injects', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    const controllers =
      (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, InvolveModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(InvolveReportingService);
    expect(controllers).toContain(InvolveController);
    const controllerDeps =
      (Reflect.getMetadata('design:paramtypes', InvolveController) as
        unknown[] | undefined) ?? [];
    expect(controllerDeps).toContain(InvolveReportingService);
  });

  it.each([
    ['Offer', Offer.name],
    ['User', User.name],
    ['Conversion', Conversion.name],
    ['FeeRate', FeeRate.name],
  ])(
    'registers the %s model, which InvolveReportingService injects',
    (_label, modelName) => {
      expect(registeredModelTokens()).toContain(getModelToken(modelName));
    },
  );
});
