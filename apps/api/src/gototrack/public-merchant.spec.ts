import type { LeanMerchant } from './gototrack.service';
import { toPublicMerchant } from './public-merchant';

const internal = {
  _id: 'abc',
  merchant_id: 'shopee-th',
  brand_id: 'brand-1',
  brand_slug: 'shopee',
  merchant_name: 'Shopee TH',
  android_packages: ['com.shopee.th'],
  domains: ['shopee.co.th'],
  offer_id: 4242,
  network_merchant_id: 8888,
  cashback_rate: '1.5%',
  affiliate_network: 'involve',
  supported_platforms: ['android'],
  enabled: true,
  confidence_threshold: 0.75,
};

describe('toPublicMerchant', () => {
  it('given an internal merchant > keeps the fields detection needs', () => {
    const result = toPublicMerchant(internal);
    expect(result.merchant_id).toBe('shopee-th');
    expect(result.merchant_name).toBe('Shopee TH');
    expect(result.android_packages).toEqual(['com.shopee.th']);
    expect(result.domains).toEqual(['shopee.co.th']);
  });

  it('given an internal merchant > drops the affiliate network ids', () => {
    const result = toPublicMerchant(internal) as Record<string, unknown>;
    expect(result.offer_id).toBeUndefined();
    expect(result.network_merchant_id).toBeUndefined();
  });

  it('given an internal merchant > drops the detection threshold', () => {
    const result = toPublicMerchant(internal) as Record<string, unknown>;
    expect(result.confidence_threshold).toBeUndefined();
  });

  it('given an internal merchant > drops the mongo _id', () => {
    const result = toPublicMerchant(internal) as Record<string, unknown>;
    expect(result._id).toBeUndefined();
  });

  it('is an allowlist, so an unknown future field is not leaked', () => {
    const result = toPublicMerchant({
      ...internal,
      internal_margin_note: 'do not ship',
    } as LeanMerchant) as Record<string, unknown>;
    expect(result.internal_margin_note).toBeUndefined();
  });
});
