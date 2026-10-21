import {
  goLinkHostRequiresResolution,
  goLinkMatchBrandTokenFromHost,
  goLinkXtraShopIdRequiringCoverage,
  parseGoLinkResolvableUrl,
  parseShopeeShopIdFromUrl,
} from './golink-resolve.util';

describe('parseGoLinkResolvableUrl', () => {
  it.each([
    'https://shopee.co.th/product/1/2',
    'http://www.oppo.com/th/',
    'https://central.co.th',
  ])('accepts %s', (value) => {
    expect(parseGoLinkResolvableUrl(value)).not.toBeNull();
  });

  it.each([
    'not a url',
    'ftp://shopee.co.th/x',
    'https://127.0.0.1/x',
    'https://[::1]/x',
    'https://localhost/x',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'https://user:pass@shopee.co.th/x',
    'https://user@shopee.co.th/x',
    'https://shopee.co.th:8443/x',
    'http://169.254.169.254/latest/meta-data',
  ])('rejects %s', (value) => {
    expect(parseGoLinkResolvableUrl(value)).toBeNull();
  });

  it('accepts 2048 characters and rejects anything longer', () => {
    const base = 'https://shopee.co.th/';
    const atBound = `${base}${'a'.repeat(2048 - base.length)}`;
    expect(parseGoLinkResolvableUrl(atBound)).not.toBeNull();
    expect(parseGoLinkResolvableUrl(`${atBound}a`)).toBeNull();
  });
});

describe('goLinkMatchBrandTokenFromHost', () => {
  it.each([
    ['shopee.co.th', 'shopee'],
    ['s.shopee.co.th', 'shopee'],
    ['th.shp.ee', 'shopee'],
    ['www.lazada.co.th', 'lazada'],
    ['vt.tiktok.com', 'tiktok'],
    ['www.trip.com', 'trip'],
    ['konvy.com', 'konvy'],
    // Not on the preview allowlist, but real catalog merchants (#2587).
    ['www.oppo.com', 'oppo'],
    ['central.co.th', 'central'],
    ['store.example.co.th', 'example'],
    // Look-alike tails never borrow the marketplace token.
    ['shopee.co.th.evil.com', 'evil'],
  ])('%s → %s', (host, token) => {
    expect(goLinkMatchBrandTokenFromHost(host)).toBe(token);
  });

  it.each(['jd.co.th', '127.0.0.1', 'localhost', ''])(
    '%s has no usable token',
    (host) => {
      expect(goLinkMatchBrandTokenFromHost(host)).toBeNull();
    },
  );
});

describe('goLinkHostRequiresResolution', () => {
  it.each(['shp.ee', 'th.shp.ee', 's.shopee.co.th', 's.shopee.vn'])(
    '%s is redirect-only',
    (host) => {
      expect(goLinkHostRequiresResolution(host)).toBe(true);
    },
  );

  it.each(['shopee.co.th', 'shopee.ee', 'lazada.co.th'])(
    '%s is not',
    (host) => {
      expect(goLinkHostRequiresResolution(host)).toBe(false);
    },
  );
});

describe('parseShopeeShopIdFromUrl', () => {
  it.each([
    ['https://shopee.co.th/Some-Item-i.12700335.43081183143', 12700335],
    ['https://shopee.co.th/product/33910323/46611519741', 33910323],
    ['https://shopee.co.th/opaanlp/12700335/43081183143?sp=1', 12700335],
  ])('%s → %s', (value, shopId) => {
    expect(parseShopeeShopIdFromUrl(new URL(value))).toBe(shopId);
  });

  it.each([
    'https://shopee.co.th/',
    'https://shopee.co.th/opaanlp',
    'https://shopee.co.th/a/b/12/34',
    'https://lazada.co.th/product/1/2',
  ])('%s is not a Shopee product page', (value) => {
    expect(parseShopeeShopIdFromUrl(new URL(value))).toBeNull();
  });
});

describe('goLinkXtraShopIdRequiringCoverage', () => {
  const product = new URL('https://shopee.co.th/product/33910323/46611519741');

  it('requires coverage for a Shopee TH product, TH by default', () => {
    expect(
      goLinkXtraShopIdRequiringCoverage({ brandToken: 'shopee', url: product }),
    ).toBe(33910323);
    expect(
      goLinkXtraShopIdRequiringCoverage({
        brandToken: 'shopee',
        url: product,
        country: 'th',
      }),
    ).toBe(33910323);
  });

  it('does not outside Thailand or for another brand', () => {
    expect(
      goLinkXtraShopIdRequiringCoverage({
        brandToken: 'shopee',
        url: product,
        country: 'VN',
      }),
    ).toBeNull();
    expect(
      goLinkXtraShopIdRequiringCoverage({ brandToken: 'lazada', url: product }),
    ).toBeNull();
  });
});
