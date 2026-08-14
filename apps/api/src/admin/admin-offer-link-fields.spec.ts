import { resolveAdminOfferLinkFields } from './admin-offer-link-fields';

/*
 * #1516 — `create` writes tracking_link, preview_url and directory_page from one
 * URL; `updateOffer` moved only tracking_link, so the first admin edit split
 * them. preview_url is not decoration: `reviewedMerchantAuthorities` falls back
 * to it when a row has no merchant_domains and the mint path selects it, so a
 * stale preview_url authorizes and routes to a stale destination while the
 * operator sees their edit saved and sticking.
 */
describe('resolveAdminOfferLinkFields', () => {
  const stored = {
    tracking_link: 'https://partner.example/original',
    preview_url: 'https://partner.example/original',
    directory_page: 'https://partner.example/original',
  };

  it('moves preview_url and directory_page with an edited tracking_link', () => {
    expect(
      resolveAdminOfferLinkFields(stored, {
        tracking_link: 'https://operator.example/authored',
      }),
    ).toEqual({
      tracking_link: 'https://operator.example/authored',
      preview_url: 'https://operator.example/authored',
      directory_page: 'https://operator.example/authored',
    });
  });

  it('trims the operator value before mirroring it', () => {
    expect(
      resolveAdminOfferLinkFields(stored, {
        tracking_link: '  https://operator.example/authored  ',
      }),
    ).toEqual({
      tracking_link: 'https://operator.example/authored',
      preview_url: 'https://operator.example/authored',
      directory_page: 'https://operator.example/authored',
    });
  });

  /*
   * The guard against over-correcting, and the reason the mirror is conditional.
   * Both callers fall back to the stored tracking_link when the payload omits
   * one, so a media / T&C / display-tag save still writes it. Mirroring
   * unconditionally would let an unrelated edit retroactively overwrite a
   * preview_url that legitimately differs — a bug in the opposite direction,
   * and one that would silently rewrite rows nobody touched.
   */
  it.each([
    ['omitted', undefined],
    ['empty', ''],
    ['whitespace only', '   '],
    ['a non-string', 42 as unknown as string],
  ])(
    'leaves preview_url and directory_page alone when tracking_link is %s',
    (_label, value) => {
      const result = resolveAdminOfferLinkFields(stored, {
        tracking_link: value,
      });

      expect(result).toEqual({
        tracking_link: 'https://partner.example/original',
      });
      // Absent keys, not undefined values: mongoSetUpdate would persist an
      // explicit undefined as a field write.
      expect(result).not.toHaveProperty('preview_url');
      expect(result).not.toHaveProperty('directory_page');
    },
  );

  it('reports no tracking_link when neither the payload nor the offer has one', () => {
    expect(resolveAdminOfferLinkFields({}, {})).toEqual({
      tracking_link: undefined,
    });
  });

  // An offer whose stored fields already disagree — the population this ticket
  // exists for — is repaired by the next edit rather than needing a migration.
  it('repairs an already-diverged offer on the next edit', () => {
    expect(
      resolveAdminOfferLinkFields(
        {
          tracking_link: 'https://operator.example/edited-last-month',
          preview_url: 'https://partner.example/stale',
          directory_page: 'https://partner.example/stale',
        },
        { tracking_link: 'https://operator.example/authored' },
      ),
    ).toEqual({
      tracking_link: 'https://operator.example/authored',
      preview_url: 'https://operator.example/authored',
      directory_page: 'https://operator.example/authored',
    });
  });
});
