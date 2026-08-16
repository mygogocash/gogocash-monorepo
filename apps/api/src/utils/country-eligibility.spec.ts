import { countryEligibilityClause } from './country';

/**
 * Regression cover for the 2026-08-16 empty-catalogue incident.
 *
 * #1891 sequences the production backfill BEFORE switching reads to the
 * derived `countries_iso` field. The switch shipped first, and because reading
 * an absent field does not degrade to "slower" but to "matches nothing",
 * production served an EMPTY catalogue: 0 of 262 offers carried
 * `countries_iso`, and `GET /offer?country=TH` returned `total: 0` against a
 * 187-offer live catalogue.
 *
 * The property under test is therefore the OR itself: an un-backfilled offer —
 * one with `countries` but no `countries_iso` — must STILL be reachable. A
 * clause that only reads `countries_iso` is what broke production.
 */
describe('countryEligibilityClause', () => {
  /** Minimal stand-in for Mongo's evaluation of the returned `$or`. */
  function matchesOffer(
    country: string,
    offer: { countries?: string; countries_iso?: string[] },
  ): boolean {
    const clause = countryEligibilityClause(country);
    if (clause === null) {
      throw new Error(`expected a clause for ${JSON.stringify(country)}`);
    }
    return clause.$or.some((arm) => {
      const iso = (arm as { countries_iso?: { $in: string[] } }).countries_iso;
      if (iso) {
        return (offer.countries_iso ?? []).some((token) =>
          iso.$in.includes(token),
        );
      }
      const legacy = (arm as { countries?: { $regex: string } }).countries;
      if (legacy && typeof offer.countries === 'string') {
        return new RegExp(legacy.$regex, 'i').test(offer.countries);
      }
      return false;
    });
  }

  // The incident, in one case.
  it('given an un-backfilled offer > then it still matches on the legacy field', () => {
    expect(
      matchesOffer('TH', { countries: 'Thailand', countries_iso: [] }),
    ).toBe(true);
  });

  it('given an un-backfilled offer with the field absent entirely > then it still matches', () => {
    expect(matchesOffer('TH', { countries: 'Malaysia, Thailand' })).toBe(true);
  });

  it('given a backfilled offer > then it matches on the indexed field', () => {
    expect(matchesOffer('TH', { countries_iso: ['TH'] })).toBe(true);
  });

  it('given the full country name as input > then an un-backfilled offer matches', () => {
    // The GoLink resolver sends `country=Thailand`, not an ISO-2 code.
    expect(matchesOffer('Thailand', { countries: 'Thailand' })).toBe(true);
  });

  // #728 — International/Global offers are sold in every market.
  it('given an International offer with no iso tokens > then it matches any market', () => {
    expect(matchesOffer('TH', { countries: 'International' })).toBe(true);
    expect(matchesOffer('VN', { countries: 'Global' })).toBe(true);
  });

  it('given a non-matching market > then it does not match either arm', () => {
    expect(matchesOffer('VN', { countries: 'Thailand' })).toBe(false);
    expect(matchesOffer('VN', { countries_iso: ['TH'] })).toBe(false);
  });

  // Must not false-match IN inside "INdonesia" — the 2026-07-10 bug the
  // token-anchored regex was written to fix. The OR must not reintroduce it.
  it('given IN > then it does not false-match Indonesia', () => {
    expect(matchesOffer('IN', { countries: 'Indonesia, Singapore' })).toBe(
      false,
    );
  });

  it('given blank input > then there is no country filter at all', () => {
    expect(countryEligibilityClause('')).toBeNull();
    expect(countryEligibilityClause('   ')).toBeNull();
    expect(countryEligibilityClause(null)).toBeNull();
    expect(countryEligibilityClause(undefined)).toBeNull();
  });

  it('carries both arms so the indexed one can serve the query', () => {
    const clause = countryEligibilityClause('TH');
    expect(clause?.$or).toHaveLength(2);
    expect(clause?.$or[0]).toHaveProperty('countries_iso');
    expect(clause?.$or[1]).toHaveProperty('countries');
  });
});
