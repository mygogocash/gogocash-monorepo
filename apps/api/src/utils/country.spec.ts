import { countryFilterRegex } from './country';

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
