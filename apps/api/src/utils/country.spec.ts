import {
  KNOWN_COUNTRY_LABELS,
  countriesToIso2Tokens,
  countryExactMatchRegex,
  countryFilterRegex,
  toIso2Server,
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

  // #1910: the label 'Korea, Republic of' contains the same comma the list uses
  // as its separator. Splitting first shreds it into two non-ISO tokens, so
  // `countries_iso` silently stops agreeing with `countryFilterRegex` on the
  // very same document — the drift the schema comment promises cannot happen.
  it('keeps a comma-containing country label intact', () => {
    expect(countriesToIso2Tokens('Korea, Republic of')).toEqual(['KR']);
  });

  it('keeps a comma-containing label intact inside a longer list', () => {
    expect(countriesToIso2Tokens('Thailand, Korea, Republic of, VN')).toEqual([
      'TH',
      'KR',
      'VN',
    ]);
    expect(countriesToIso2Tokens('korea, republic of, International')).toEqual([
      'KR',
      'INTERNATIONAL',
    ]);
  });

  it('agrees with countryFilterRegex for every label in the table', () => {
    // Property-style guard: for each known label the derived token must be one
    // the read-side regex also matches on a document holding that exact label.
    // Any future comma-containing label fails here before it can ship.
    for (const label of KNOWN_COUNTRY_LABELS) {
      const tokens = countriesToIso2Tokens(label);
      expect({ label, tokens }).toEqual({
        label,
        tokens: [toIso2Server(label)],
      });

      const source = countryFilterRegex(tokens[0]);
      expect(source).not.toBeNull();
      expect(new RegExp(source as string, 'i').test(label)).toBe(true);
    }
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
