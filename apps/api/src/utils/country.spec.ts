import {
  countriesToIso2Tokens,
  countryExactMatchRegex,
  countryFilterRegex,
} from './country';

describe('countriesToIso2Tokens — countries_iso dual-write (M2)', () => {
  it('canonicalises full names and ISO-2, dedup and order-preserving', () => {
    expect(countriesToIso2Tokens('Thailand, vietnam, VN , PH')).toEqual([
      'TH',
      'VN',
      'PH',
    ]);
  });

  it('keeps the International/Global availability markers as tokens', () => {
    expect(countriesToIso2Tokens('International')).toEqual(['INTERNATIONAL']);
    expect(countriesToIso2Tokens('TH, global')).toEqual(['TH', 'GLOBAL']);
  });

  it('returns empty for blank input (row stays invisible, never mis-tagged)', () => {
    expect(countriesToIso2Tokens('')).toEqual([]);
    expect(countriesToIso2Tokens(undefined)).toEqual([]);
    expect(countriesToIso2Tokens(' , ')).toEqual([]);
  });
});

describe('countryExactMatchRegex — single-value country fields (M2)', () => {
  it('matches every known spelling, whole-string anchored', () => {
    const source = countryExactMatchRegex('VN');
    expect(source).not.toBeNull();
    const regex = new RegExp(source as string, 'i');
    expect(regex.test('Vietnam')).toBe(true);
    expect(regex.test('VN')).toBe(true);
    expect(regex.test('Vietnam2')).toBe(false);
    expect(regex.test('TH,Vietnam')).toBe(false);
  });

  it('returns null for blank input', () => {
    expect(countryExactMatchRegex('')).toBeNull();
    expect(countryExactMatchRegex(undefined)).toBeNull();
  });
});

// #728: legacy `International`/`Global` offers are available in every market, so
// the country browse filter must match them for any requested country while
// still excluding unrelated single-country offers.
describe('countryFilterRegex — International/Global visibility', () => {
  const matches = (country: string, stored: string): boolean => {
    const source = countryFilterRegex(country);
    expect(source).not.toBeNull();
    return new RegExp(source as string, 'i').test(stored);
  };

  it('matches an International/Global offer for any country filter', () => {
    expect(matches('TH', 'International')).toBe(true);
    expect(matches('TH', 'Global')).toBe(true);
    expect(matches('MY', 'International')).toBe(true);
    expect(matches('TH', 'TH,International')).toBe(true);
  });

  it('still matches the requested country and its full-name label', () => {
    expect(matches('TH', 'TH')).toBe(true);
    expect(matches('TH', 'Thailand')).toBe(true);
  });

  it('does not match an unrelated single-country offer', () => {
    expect(matches('TH', 'TW')).toBe(false);
    expect(matches('TH', 'Taiwan')).toBe(false);
  });

  it('returns null for blank input', () => {
    expect(countryFilterRegex('')).toBeNull();
    expect(countryFilterRegex(undefined)).toBeNull();
  });
});
