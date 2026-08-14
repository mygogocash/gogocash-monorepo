import { resolveAdminOfferLinkFields } from './admin-offer-link-fields';

/*
 * #1516 — this spec is a FENCE against re-adding the preview_url mirror.
 *
 * The ticket proposed that an admin edit move preview_url and directory_page in
 * step with tracking_link, "matching what create already does". That shipped in
 * #1833 and was wrong: measured in production on 2026-08-15, managed offers hold
 * an affiliate-network tracking_link (invl.me) alongside a merchant-storefront
 * preview_url (shopee.co.id, tiktok.com, shein.com), and 0 of 64 non-managed rows
 * had the three fields equal. They are different things.
 *
 * Mirroring therefore replaces a merchant host with the network's — and because
 * reviewedMerchantAuthorities falls back to preview_url, that makes the affiliate
 * network the merchant authority on the field the mint routes against.
 *
 * So: an admin edit writes tracking_link and nothing else. The assertions below
 * are deliberately negative.
 */
describe('resolveAdminOfferLinkFields', () => {
  const stored = {
    tracking_link: 'https://invl.me/aff_m?offer_id=00000',
    preview_url: 'https://merchant.example/storefront',
    directory_page: 'https://merchant.example/storefront',
  };

  it('writes the operator link to tracking_link only', () => {
    expect(
      resolveAdminOfferLinkFields(stored, {
        tracking_link: 'https://invl.me/aff_m?offer_id=99999',
      }),
    ).toEqual({ tracking_link: 'https://invl.me/aff_m?offer_id=99999' });
  });

  /*
   * The load-bearing assertion. If this ever fails, someone has re-added the
   * mirror and every admin edit is about to overwrite a merchant storefront with
   * an affiliate redirect.
   */
  it('never writes preview_url or directory_page', () => {
    const result = resolveAdminOfferLinkFields(stored, {
      tracking_link: 'https://invl.me/aff_m?offer_id=99999',
    });

    expect(result).not.toHaveProperty('preview_url');
    expect(result).not.toHaveProperty('directory_page');
  });

  it('trims the operator value', () => {
    expect(
      resolveAdminOfferLinkFields(stored, {
        tracking_link: '  https://invl.me/aff_m?offer_id=99999  ',
      }),
    ).toEqual({ tracking_link: 'https://invl.me/aff_m?offer_id=99999' });
  });

  // A partial save — media, T&C, display tags — keeps the stored link rather
  // than blanking it, which is what both callers relied on before this helper.
  it.each([
    ['omitted', undefined],
    ['empty', ''],
    ['whitespace only', '   '],
    ['a non-string', 42 as unknown as string],
  ])('falls back to the stored link when tracking_link is %s', (_l, value) => {
    expect(
      resolveAdminOfferLinkFields(stored, { tracking_link: value }),
    ).toEqual({ tracking_link: 'https://invl.me/aff_m?offer_id=00000' });
  });

  it('reports no link when neither the payload nor the offer has one', () => {
    expect(resolveAdminOfferLinkFields({}, {})).toEqual({
      tracking_link: undefined,
    });
  });

  // The merchant storefront is left exactly as found, whatever the edit.
  it('leaves a merchant preview_url untouched on every shape of edit', () => {
    for (const payload of [
      { tracking_link: 'https://invl.me/aff_m?offer_id=99999' },
      { tracking_link: '' },
      {},
    ]) {
      const result = resolveAdminOfferLinkFields(stored, payload);
      expect(result).not.toHaveProperty('preview_url');
    }
  });
});
