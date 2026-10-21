import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
 * Asserted against source on both sides, because neither omission produces a
 * type error, a runtime throw, or an empty screen — the exact profile of a bug
 * that survives review.
 */

// apps/api/src/offer -> repo root
const repoRoot = resolve(__dirname, '../../../..');

const offerServiceSource = readFileSync(
  resolve(repoRoot, 'apps/api/src/offer/offer.service.ts'),
  'utf8',
);
const catalogMapperSource = readFileSync(
  resolve(repoRoot, 'apps/app/src/api/catalogMapper.ts'),
  'utf8',
);

/** The `.populate('offer_id', [...])` list inside `getFavoriteOfferByUser`. */
function favoritesProjection(): string[] {
  const method = offerServiceSource.slice(
    offerServiceSource.indexOf('async getFavoriteOfferByUser('),
  );
  const start = method.indexOf(".populate('offer_id', [");
  expect(start).toBeGreaterThan(-1);
  const list = method.slice(start, method.indexOf('])', start));
  return [...list.matchAll(/'([a-z_]+)'/g)]
    .map((match) => match[1])
    .filter((field) => field !== 'offer_id' || true);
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
