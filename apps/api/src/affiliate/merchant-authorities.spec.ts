import { belongsToAuthoritativeHost } from './merchant-authorities';

describe('belongsToAuthoritativeHost (#3054: host rule moved from the mint service)', () => {
  const tiktok = ['https://shop.tiktok.com'];

  it('accepts a page on the authority host itself', () => {
    expect(
      belongsToAuthoritativeHost(
        'https://shop.tiktok.com/view/product/1',
        tiktok,
      ),
    ).toBe(true);
  });

  it('accepts a subdomain of the authority host', () => {
    expect(
      belongsToAuthoritativeHost(
        'https://m.shop.tiktok.com/view/product/1',
        tiktok,
      ),
    ).toBe(true);
  });

  it.each([
    [
      'a host that only ends with the authority name',
      'https://evilshop.tiktok.com/x',
    ],
    [
      'a host that starts with the authority name',
      'https://shop.tiktok.com.evil.example/x',
    ],
  ])('refuses %s', (_label, candidate) => {
    expect(belongsToAuthoritativeHost(candidate, tiktok)).toBe(false);
  });

  it('accepts a merchant-owned short domain of the registrable domain', () => {
    expect(
      belongsToAuthoritativeHost('https://shp.ee/abc123', [
        'https://shopee.co.th',
      ]),
    ).toBe(true);
  });

  it('ignores an authority that is not a safe link', () => {
    expect(
      belongsToAuthoritativeHost('https://shop.tiktok.com/x', [
        'javascript:alert(1)',
      ]),
    ).toBe(false);
  });
});
