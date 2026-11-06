import {
  goLinkHostRequiresResolution,
  goLinkMatchBrandTokenFromHost,
  goLinkXtraShopIdRequiringCoverage,
  isShopeeFoodUrl,
  parseGoLinkResolvableUrl,
  parseShopeeShopIdFromUrl,
} from './golink-resolve.util';

/*
 * #4951: the same table as the app's `isShopeeFoodGoLinkUrl` cases in
 * apps/app/src/__tests__/golink-resolve.test.ts, so both resolvers refuse the
 * same links. The mmp link is the hop #2615 recorded after
 * `spf.shopee.co.th/2gB3DolGuT` (its generated values replaced).
 */
const MMP_FOOD =
  'https://mmp.shopee.co.th/mmp/v1/uls_click?brandId=0&merchantId=12590197' +
  '&storeId=10333767&mmp_pid=an_15310100007&mmp_r_os=android' +
  '&mmp_conversion_app=0&shareChannel=copy_link&restaurantId=null' +
  '&utm_medium=affiliate_food&utm_source=an_15310100007' +
  '&utm_campaign=food_abc123&utm_term=def456&uls_trackid=ghi789';
const MMP_MARKETPLACE =
  'https://mmp.shopee.co.th/mmp/v1/uls_click?mmp_pid=an_15310100007' +
  '&utm_medium=affiliates&utm_source=an_15310100007&utm_campaign=-';

describe('isShopeeFoodUrl', () => {
  it.each([
    'https://spf.shopee.co.th/2gB3DolGuT',
    'https://SPF.Shopee.co.th/share?id=1',
    'https://spf.shopee.co.th./2gB3DolGuT',
    'https://shopee.co.th/now-food/shop/1234567',
    'https://www.shopee.co.th/now-food',
    'https://shopee.co.th/now-food/',
    'https://shopee.co.th/Now-Food/affiliate/landing-page?tab=buy',
    MMP_FOOD,
    'https://mmp.shopee.co.th/mmp/v1/uls_click?utm_medium=Affiliate_Food',
  ])('%s is a ShopeeFood link', (value) => {
    expect(isShopeeFoodUrl(new URL(value))).toBe(true);
  });

  it.each([
    'https://shopee.co.th/',
    'https://shopee.co.th/shop/123456',
    'https://shopee.co.th/product/123/456',
    'https://shopee.co.th/Some-Item-i.123.456',
    'https://shopee.co.th/opaanlp/12700335/43081183143',
    'https://shopee.co.th/search?keyword=now-food',
    'https://shopee.co.th/now-foodie-shop',
    'https://shopee.co.th/shop/now-food',
    'https://s.shopee.co.th/8KpFUUfV1s',
    'https://shp.ee/abc',
    'https://now-food.example.com/now-food',
    'https://spf.shopee.co.th.evil.com/x',
    'https://shopee.co.th.evil.com/now-food',
    'https://lazada.co.th/now-food',
    MMP_MARKETPLACE,
    'https://mmp.shopee.co.th/mmp/v1/uls_click?utm_source=affiliate_food',
    'https://lazada.co.th/?utm_medium=affiliate_food',
  ])('%s is left to the marketplace rules', (value) => {
    expect(isShopeeFoodUrl(new URL(value))).toBe(false);
  });
});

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
