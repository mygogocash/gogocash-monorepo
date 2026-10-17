import { normalizeBrandSlugInput, slugifyBrandName } from './brand-slug';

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

describe('normalizeBrandSlugInput', () => {
  it('re-slugifies a pasted value so CSV and form paths stay consistent', () => {
    expect(normalizeBrandSlugInput('Baby_Deep_Sleep')).toBe('baby-deep-sleep');
    expect(normalizeBrandSlugInput('adguard-vpn')).toBe('adguard-vpn');
  });
});
