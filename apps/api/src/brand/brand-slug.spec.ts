import { Types } from 'mongoose';

import {
  brandSlugConflictMessage,
  brandSlugTakenFilter,
  lookupStemFromBrand,
  normalizeBrandSlugInput,
  shopSlugConflictMessage,
  shopSlugTakenFilter,
  slugifyBrandForLookup,
  slugifyBrandName,
} from './brand-slug';

describe('slugifyBrandName', () => {
  it('produces lowercase kebab-case and strips punctuation', () => {
    expect(slugifyBrandName('Baby Deep Sleep')).toBe('baby-deep-sleep');
    expect(slugifyBrandName('AdGuard VPN')).toBe('adguard-vpn');
    expect(slugifyBrandName('Sand & Sky')).toBe('sand-sky');
    expect(slugifyBrandName('OiiOii.AI')).toBe('oiioii-ai');
    expect(slugifyBrandName('360 Total Security')).toBe('360-total-security');
    expect(slugifyBrandName('  Café  Étoile! ')).toBe('cafe-etoile');
    expect(slugifyBrandName('Foo (Bar)')).toBe('foo-bar');
  });

  it('collapses runs of separators and trims edges', () => {
    expect(slugifyBrandName('A---B')).toBe('a-b');
    expect(slugifyBrandName('__hello__')).toBe('hello');
    expect(slugifyBrandName('')).toBe('');
  });
});

describe('slugifyBrandForLookup', () => {
  it('keeps underscore stems for lookup_value / dedupe (not kebab)', () => {
    expect(slugifyBrandForLookup('Bangkok Airways')).toBe('bangkok_airways');
    expect(slugifyBrandForLookup('AdGuard VPN')).toBe('adguard_vpn');
    expect(slugifyBrandForLookup('  Café  Étoile! ')).toBe('cafe_etoile');
    expect(slugifyBrandForLookup('A---B')).toBe('a_b');
  });
});

describe('normalizeBrandSlugInput', () => {
  it('re-slugifies a pasted value so CSV and form paths stay consistent', () => {
    expect(normalizeBrandSlugInput('Baby_Deep_Sleep')).toBe('baby-deep-sleep');
    expect(normalizeBrandSlugInput('adguard-vpn')).toBe('adguard-vpn');
  });
});

describe('lookupStemFromBrand', () => {
  it('prefers name-derived underscore stem over kebab brand_slug', () => {
    expect(
      lookupStemFromBrand({
        brandName: 'AdGuard VPN',
        brandSlug: 'adguard-vpn',
      }),
    ).toBe('adguard_vpn');
  });

  it('falls back to converting hyphens in brand_slug', () => {
    expect(
      lookupStemFromBrand({ brandName: '', brandSlug: 'adguard-vpn' }),
    ).toBe('adguard_vpn');
  });
});

describe('slug taken filters (#3980 / #4365)', () => {
  it('given a brand slug > then current and former slugs both count as taken', () => {
    const exclude = new Types.ObjectId();
    expect(brandSlugTakenFilter('shopee-th', exclude)).toEqual({
      $or: [{ brand_slug: 'shopee-th' }, { former_slugs: 'shopee-th' }],
      _id: { $ne: exclude },
    });
    expect(shopSlugTakenFilter('shopee-shop')).toEqual({
      shop_slug: 'shopee-shop',
    });
    expect(brandSlugConflictMessage('taken')).toContain('"taken"');
    expect(shopSlugConflictMessage('taken')).toContain('"taken"');
  });
});
