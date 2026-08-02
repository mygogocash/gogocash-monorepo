import { model } from 'mongoose';
import {
  GototrackMerchant,
  GototrackMerchantSchema,
} from './gototrack-merchant.schema';

/**
 * #972 defect 4 — `enabled` defaulted to `true` while the entire product treats
 * a GoGoTrack merchant as opt-in: every row in
 * `seeds/default-gototrack-merchants.ts` ships `enabled: false` ("Disabled by
 * default until ops maps each row to a verified Involve offer"), and
 * `GototrackService.listMerchants` filters `{ enabled: true }`.
 *
 * So the schema default was the one place that disagreed with the policy. Any
 * writer that inserts a merchant WITHOUT naming `enabled` would publish it to
 * customers immediately — a live merchant with an unverified `offer_id`, which
 * is exactly the wrong-advertiser attribution risk #972 defect 3 was about.
 *
 * The seed script is safe today (`buildMerchantUpdate` puts
 * `enabled: merchant.enabled` in `$setOnInsert`), and there is no admin UI for
 * merchants at all yet — so this is defence in depth for the writer that does
 * not exist yet: a future admin form, an importer, or a manual insert. Making
 * "live" opt-in means forgetting the field fails safe.
 */
describe('GototrackMerchantSchema > enabled default', () => {
  it('given the enabled path > defaults to false so a merchant is opt-in', () => {
    expect(GototrackMerchantSchema.path('enabled').options.default).toBe(false);
  });

  it('given a merchant document created without enabled > it is not live', () => {
    const MerchantModel = model<GototrackMerchant>(
      'GototrackMerchantEnabledDefaultSpec',
      GototrackMerchantSchema,
    );
    const doc = new MerchantModel({
      merchant_id: 'merchant-spec',
      detection_method: 'android_package',
      brand_slug: 'spec',
      merchant_name: 'Spec Brand',
    });
    expect(doc.enabled).toBe(false);
  });
});
