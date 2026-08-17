import {
  KNOWN_COUNTRY_LABELS,
  countriesToIso2Tokens,
  countryExactMatchRegex,
  countryIsoInTokens,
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

  it('derives exactly one canonical token for every label in the table', () => {
    // Property-style guard: any future comma-containing label fails here before
    // it can ship. This used to also assert agreement with the read-side regex;
    // the #1891 contract phase deleted that regex, so the surviving requirement
    // is that the write side and the read side agree on the TOKEN — asserted
    // end to end below in "International/Global visibility".
    for (const label of KNOWN_COUNTRY_LABELS) {
      const tokens = countriesToIso2Tokens(label);
      expect({ label, tokens }).toEqual({
        label,
        tokens: [toIso2Server(label)],
      });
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
describe('countries_iso — International/Global visibility', () => {
  /**
   * End to end across the two halves that must agree: the WRITE side derives the
   * stored tokens, the READ side derives the query tokens, and a match is a
   * token-set intersection. Post-#1891 there is no regex in this path at all, so
   * this is the only place the two sides are checked against each other.
   */
  const matches = (country: string, stored: string): boolean => {
    const queryTokens = countryIsoInTokens(country);
    expect(queryTokens).not.toBeNull();
    const storedTokens = countriesToIso2Tokens(stored);
    return storedTokens.some((token) =>
      (queryTokens as readonly string[]).includes(token),
    );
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
    expect(countryIsoInTokens('')).toBeNull();
    expect(countryIsoInTokens(undefined)).toBeNull();
  });
});
