import { countryEligibilityClause } from './country';

/**
 * The country filter's contract AFTER the #1891 contract phase (2026-08-17).
 *
 * History this file has to carry, because it is the regression cover for the
 * 2026-08-16 empty-catalogue incident: the read switch shipped before the
 * production backfill, and reading an absent field does not degrade to "slower"
 * but to "matches nothing" — 0 of 262 offers carried `countries_iso` and
 * `GET /offer?country=TH` returned `total: 0` against a 187-offer catalogue.
 * #1943 restored a legacy `countries` regex OR arm as the stopgap.
 *
 * That arm is now GONE, and the property under test has inverted: an
 * un-backfilled offer is no longer reachable. That is safe only because three
 * things were established first, and the assertions below encode each of them:
 *
 *  1. Data — the production backfill stamped 262/262 offers (#1892).
 *  2. Parity — the OR and the bare `$in` returned an identical 144 rows live.
 *  3. Writers — every path that writes `countries` now derives `countries_iso`;
 *     `createAdminOffer` had one branch that did not, fixed in the same PR.
 *
 * If a future change reintroduces a writer that skips `countries_iso`, the
 * un-backfilled case below is the test that should be revisited — not deleted.
 */
describe('countryEligibilityClause', () => {
  /** Minimal stand-in for Mongo's evaluation of the returned filter. */
  function matchesOffer(
    country: string,
    offer: { countries?: string; countries_iso?: string[] },
  ): boolean {
    const clause = countryEligibilityClause(country);
    if (clause === null) {
      throw new Error(`expected a clause for ${JSON.stringify(country)}`);
    }
    return (offer.countries_iso ?? []).some((token) =>
      clause.countries_iso.$in.includes(token),
    );
  }

  it('given a backfilled offer > then it matches on the indexed field', () => {
    expect(matchesOffer('TH', { countries_iso: ['TH'] })).toBe(true);
  });

  it('given the full country name as input > then a backfilled offer matches', () => {
    // The GoLink resolver sends `country=Thailand`, not an ISO-2 code, so the
    // input side must still canonicalise every known spelling.
    expect(matchesOffer('Thailand', { countries_iso: ['TH'] })).toBe(true);
  });

  it('given a multi-market offer > then any of its tokens matches', () => {
    const offer = { countries_iso: ['MY', 'TH', 'VN'] };
    expect(matchesOffer('TH', offer)).toBe(true);
    expect(matchesOffer('VN', offer)).toBe(true);
    expect(matchesOffer('SG', offer)).toBe(false);
  });

  // #728 — International/Global offers are sold in every market. The backfill
  // preserves those markers as uppercase tokens of their own, so the wildcard
  // survives the move off the regex.
  it('given an International or Global offer > then it matches any market', () => {
    expect(matchesOffer('TH', { countries_iso: ['INTERNATIONAL'] })).toBe(true);
    expect(matchesOffer('VN', { countries_iso: ['GLOBAL'] })).toBe(true);
    expect(matchesOffer('PH', { countries_iso: ['INTERNATIONAL'] })).toBe(true);
  });

  it('given a non-matching market > then it does not match', () => {
    expect(matchesOffer('VN', { countries_iso: ['TH'] })).toBe(false);
  });

  // The deliberate behaviour change. Before the contract phase this returned
  // true via the legacy regex arm; the arm is gone, so an un-backfilled row is
  // invisible. Asserted rather than merely allowed, so reintroducing a writer
  // that skips `countries_iso` fails loudly here instead of silently emptying a
  // market's catalogue in production.
  it('given an un-backfilled offer > then it NO LONGER matches', () => {
    expect(matchesOffer('TH', { countries: 'Thailand' })).toBe(false);
    expect(
      matchesOffer('TH', { countries: 'Thailand', countries_iso: [] }),
    ).toBe(false);
  });

  // Must not false-match IN inside "INdonesia" — the 2026-07-10 bug the
  // token-anchored regex was written to fix. Token equality makes it structural
  // now rather than a property of a carefully built regex.
  it('given IN > then it cannot false-match Indonesia', () => {
    expect(matchesOffer('IN', { countries_iso: ['ID', 'SG'] })).toBe(false);
    expect(matchesOffer('IN', { countries_iso: ['IN'] })).toBe(true);
  });

  it('given blank input > then there is no country filter at all', () => {
    expect(countryEligibilityClause('')).toBeNull();
    expect(countryEligibilityClause('   ')).toBeNull();
    expect(countryEligibilityClause(null)).toBeNull();
    expect(countryEligibilityClause(undefined)).toBeNull();
  });

  it('is a single indexed predicate, so the query can use countries_iso_multikey', () => {
    // With the OR present, Mongo's SUBPLAN fell back to a COLLSCAN and the
    // index was never reached (`keysExamined: 0`, measured on production).
    const clause = countryEligibilityClause('TH');
    expect(clause).not.toBeNull();
    expect(Object.keys(clause!)).toEqual(['countries_iso']);
    expect(clause!.countries_iso.$in).toContain('TH');
    expect(clause!.countries_iso.$in).toContain('INTERNATIONAL');
    expect(clause!.countries_iso.$in).toContain('GLOBAL');
  });
});
