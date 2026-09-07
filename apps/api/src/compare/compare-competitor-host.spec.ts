import { isAllowedGoLinkPreviewHost } from 'src/golink/golink-preview.util';

import {
  parseCompareCompetitorHost,
  shopbackIsGoLinkForbidden,
} from './compare-competitor-host';

describe('parseCompareCompetitorHost', () => {
  it('maps shopback.co.th/shopee to the Shopee brand token', () => {
    expect(parseCompareCompetitorHost('https://shopback.co.th/shopee')).toEqual(
      {
        platform: 'shopback',
        brandToken: 'shopee',
        canonicalMerchantUrl: 'https://shopee.co.th',
      },
    );
  });

  it('accepts www and a longer path after the brand slug', () => {
    expect(
      parseCompareCompetitorHost('https://www.shopback.co.th/lazada/store/1'),
    ).toMatchObject({
      platform: 'shopback',
      brandToken: 'lazada',
      canonicalMerchantUrl: 'https://www.lazada.co.th',
    });
  });

  it('rejects an unknown Shopback path', () => {
    expect(
      parseCompareCompetitorHost('https://shopback.co.th/unknown'),
    ).toBeNull();
  });

  it('rejects a Shopback URL with no path slug', () => {
    expect(parseCompareCompetitorHost('https://shopback.co.th/')).toBeNull();
  });

  it('rejects evil.com and does not treat Shopback as a GoLink host', () => {
    expect(parseCompareCompetitorHost('https://evil.com/shopee')).toBeNull();
    expect(isAllowedGoLinkPreviewHost('shopback.co.th')).toBe(false);
    expect(shopbackIsGoLinkForbidden()).toBe(true);
  });

  it('rejects http and userinfo the same way GoLink preview does', () => {
    expect(
      parseCompareCompetitorHost('http://shopback.co.th/shopee'),
    ).toBeNull();
    expect(
      parseCompareCompetitorHost('https://user:pass@shopback.co.th/shopee'),
    ).toBeNull();
  });
});
