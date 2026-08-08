import { reviewedMerchantAuthorities } from './affiliate-tracking.service';

/**
 * Diagnosability of the "deeplink host does not match the selected merchant" 400.
 *
 * A production click-out for TikTok Shop failed with that 400 on 2026-08-07, and
 * answering "which field is wrong?" needed a code excavation, because an invalid
 * `merchant_domains` entry was dropped SILENTLY. A list that looks populated in
 * admin can be effectively empty, and nothing said so — so the operator sees a
 * configured offer, and the member sees a Shop Now button that never works.
 *
 * These pin the drop as reportable, not the validation itself, which is unchanged.
 */
describe('reviewedMerchantAuthorities', () => {
  const offer = (overrides: Record<string, unknown> = {}) =>
    ({
      merchant_domains: [],
      preview_url: 'https://fallback.example',
      ...overrides,
    }) as never;

  it('accepts clean domains and reports nothing dropped', () => {
    const result = reviewedMerchantAuthorities(
      'involve',
      offer({ merchant_domains: ['shop.tiktok.com', 'tiktok.com'] }),
    );

    expect(result.authorities).toHaveLength(2);
    expect(result.discarded).toEqual([]);
  });

  it('strips www so a www-prefixed entry still counts', () => {
    const result = reviewedMerchantAuthorities(
      'involve',
      offer({ merchant_domains: ['www.tiktok.com'] }),
    );

    expect(result.authorities).toHaveLength(1);
    expect(result.discarded).toEqual([]);
  });

  /**
   * The trap. Each of these looks like a domain in an admin text field and is
   * rejected by the character class, so the entry vanishes.
   */
  it.each([
    ['a scheme prefix', 'https://shop.tiktok.com'],
    ['a path', 'shop.tiktok.com/product'],
    ['a doubled dot', 'shop..tiktok.com'],
    ['an inner space', 'shop tiktok.com'],
    ['a trailing slash', 'shop.tiktok.com/'],
  ])(
    'reports %s as discarded instead of dropping it silently',
    (_label, entry) => {
      const result = reviewedMerchantAuthorities(
        'involve',
        offer({ merchant_domains: [entry] }),
      );

      // Assert the fallback took over, not merely that the raw entry is absent:
      // `authorities` holds `https://`-prefixed, lowercased, de-www'd values, so
      // it could never contain a raw entry for any of these cases and
      // `not.toContain(entry)` would pass even if the character class were
      // loosened into accepting one.
      expect(result.authorities).toEqual(['https://fallback.example']);
      expect(result.discarded).toContain(entry);
    },
  );

  /**
   * The worst case, and the one that matches the production symptom: every entry
   * is invalid, so the list silently becomes preview_url-only. The offer looks
   * configured for several hosts and behaves as if configured for one.
   */
  it('falls back to preview_url when every entry was invalid, and says which were lost', () => {
    const result = reviewedMerchantAuthorities(
      'involve',
      offer({ merchant_domains: ['https://shop.tiktok.com', 'bad domain'] }),
    );

    expect(result.authorities).toEqual(['https://fallback.example']);
    expect(result.discarded).toHaveLength(2);
  });

  it('keeps accesstrade fallback empty — its preview_url is a provider endpoint', () => {
    const result = reviewedMerchantAuthorities('accesstrade', offer());

    expect(result.authorities).toEqual([]);
  });

  it('survives a non-array or non-string merchant_domains', () => {
    expect(
      reviewedMerchantAuthorities('involve', offer({ merchant_domains: null }))
        .authorities,
    ).toEqual(['https://fallback.example']);
    const mixed = reviewedMerchantAuthorities(
      'involve',
      offer({ merchant_domains: [123, 'tiktok.com'] }),
    );
    expect(mixed.authorities).toHaveLength(1);
    expect(mixed.discarded).toHaveLength(1);
  });

  /**
   * The one shape the diagnostic could not see. `Array.isArray` is false for a
   * scalar, so the parsing branch was skipped entirely, `discarded` stayed
   * empty, and the offer fell through to preview_url with nothing said — the
   * exact silent drop this function exists to end.
   *
   * No in-app path produces it: the admin DTO takes a comma/newline-separated
   * STRING and the controller splits it to an array before the service sees it,
   * and the schema is `@Prop({ type: [String] })` so Mongoose casts a scalar on
   * any model write. It is reachable anyway because reads are `.lean()`, which
   * does no casting — so a raw-driver write, a manual mongosh edit, a legacy
   * document, or the other stack on this shared database surfaces verbatim.
   *
   * That is the argument FOR reporting it rather than against: a shape no code
   * path in this service can explain is the one an operator most needs named.
   */
  it('reports a scalar merchant_domains instead of skipping it silently', () => {
    const result = reviewedMerchantAuthorities(
      'involve',
      offer({ merchant_domains: 'tiktok.com' }),
    );

    expect(result.authorities).toEqual(['https://fallback.example']);
    expect(result.discarded).toHaveLength(1);
    // Name the shape, so the log says why it was unusable.
    expect(result.discarded[0]).toMatch(/string/);
  });

  /**
   * The other half of the distinction, and the reason this is not just
   * `!Array.isArray(...)`. Most offers legitimately have no configured domains;
   * warning on those would fire on every mint of every such offer and bury the
   * signal the scalar case is meant to raise.
   */
  it.each([
    ['undefined', undefined],
    ['null', null],
  ])(
    'stays silent when merchant_domains is simply absent (%s)',
    (_l, value) => {
      const result = reviewedMerchantAuthorities(
        'involve',
        offer({ merchant_domains: value }),
      );

      expect(result.authorities).toEqual(['https://fallback.example']);
      expect(result.discarded).toEqual([]);
    },
  );

  it('reports a non-array object merchant_domains too', () => {
    const result = reviewedMerchantAuthorities(
      'involve',
      offer({ merchant_domains: { 0: 'tiktok.com' } }),
    );

    expect(result.discarded).toHaveLength(1);
    expect(result.discarded[0]).toMatch(/object/);
  });
});
