import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { FAVORITE_OFFER_CARD_FIELDS } from './offer-favorite.port';

/*
 * #1414 follow-up — the favorites projection is a cross-app contract.
 *
 * Since #1447 the mobile app renders favorites through the SAME mapper as the
 * catalog (`mapOffersToCatalogBrands`, reached via `favoriteResource.ts`). That
 * mapper gates visibility on `isCustomerVisibleOffer({ disabled, status })`, so
 * a projection that omits those two fields does not fail loudly — it silently
 * passes every row, and a brand that has since been disabled or rejected renders
 * as a live card on the one screen the member curated by hand.
 *
 * The quieter half is the same shape: without `categories` and
 * `offer_display_tags` the card falls back to "Others" and never shows the Grab
 * Coupon pill, so one brand looks different here than everywhere else.
 *
 * Asserted against the favorites port's field list and the client mapper's
 * source, because neither omission produces a type error, a runtime throw, or
 * an empty screen, the exact profile of a bug that survives review. Since
 * #6463 Part 11 the list is `FAVORITE_OFFER_CARD_FIELDS` (the favorites port),
 * which the MongoDB adapter sends as its select; the adapter's own spec pins
 * that select, so this file pins what the list holds.
 */

// apps/api/src/offer -> repo root
const repoRoot = resolve(__dirname, '../../../..');

const catalogMapperSource = readFileSync(
  resolve(repoRoot, 'apps/app/src/api/catalogMapper.ts'),
  'utf8',
);

/** The offer fields each favorite on the list carries. */
function favoritesProjection(): string[] {
  return [...FAVORITE_OFFER_CARD_FIELDS];
}

describe('favorite offers > client card projection contract', () => {
  it('selects the visibility fields, so a disabled or rejected favorite cannot render', () => {
    const projection = favoritesProjection();

    // Both are read by isCustomerVisibleOffer. Missing them means the gate
    // silently passes rather than filtering.
    expect(projection).toContain('status');
    expect(projection).toContain('disabled');
  });

  it('selects every display field the shared brand card reads', () => {
    const projection = favoritesProjection();

    for (const field of [
      'offer_name',
      'offer_name_display',
      'commission_store',
      'product_type',
      'logo',
      'logo_desktop',
      'logo_mobile',
      'offer_display_tags',
      'categories',
      'countries',
      'is_global',
    ]) {
      expect(projection).toContain(field);
    }
  });

  it("#3129 > sends the member-rate fields for the card's rate, never the partner's own terms", () => {
    // The card's rate is `formatCatalogCashback`: commission_store, then the
    // member's product-type rows. With only `commissions` here a favorite
    // showed the partner's raw rate, above what members are paid.
    const projection = favoritesProjection();

    expect(projection).toContain('commission_store');
    expect(projection).toContain('product_type');
    expect(projection).not.toContain('commissions');
  });

  it('still matches what the client mapper actually consumes', () => {
    // If the client stops gating on these, this projection can shrink — but that
    // has to be a deliberate edit here, not a silent divergence.
    expect(catalogMapperSource).toContain('isCustomerVisibleOffer({');
    expect(catalogMapperSource).toContain('disabled');
    expect(catalogMapperSource).toContain('status');
    expect(catalogMapperSource).toContain(
      'offer.offer_display_tags?.grab_coupon_tag',
    );
    expect(catalogMapperSource).toContain('offer.countries');
    expect(catalogMapperSource).toContain('offer.is_global');
  });
});
