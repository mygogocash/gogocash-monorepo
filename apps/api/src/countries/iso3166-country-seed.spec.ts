import {
  buildIso3166CountrySeed,
  ISO3166_ALPHA2_CODES,
  iso3166PrimaryTimezoneMap,
  SEEDED_COUNTRIES,
} from '@gogocash/contracts';

describe('buildIso3166CountrySeed (#2185 Phase 2a)', () => {
  it('covers every committed ISO-3166 alpha-2 code', () => {
    const seed = buildIso3166CountrySeed();
    expect(seed).toHaveLength(ISO3166_ALPHA2_CODES.length);
    expect(seed.map((row) => row.iso2)).toEqual([...ISO3166_ALPHA2_CODES]);
  });

  it('preserves authored seed rows byte-for-byte on fee_lane, rails, and locale', () => {
    const seed = buildIso3166CountrySeed();
    for (const authored of SEEDED_COUNTRIES) {
      const row = seed.find((candidate) => candidate.iso2 === authored.iso2);
      expect(row).toEqual(authored);
    }
  });

  it('gives new markets English + crypto + USD', () => {
    const seed = buildIso3166CountrySeed();
    const brazil = seed.find((row) => row.iso2 === 'BR');
    expect(brazil).toMatchObject({
      iso2: 'BR',
      locale_ids: ['en'],
      payout_rails: ['crypto'],
      fee_lane: 'USD',
    });
    expect(brazil?.name).toMatch(/Brazil/i);
  });

  it('uses parseable IANA timezones for every map entry', () => {
    const map = iso3166PrimaryTimezoneMap();
    for (const [iso2, zone] of Object.entries(map)) {
      expect(zone).toMatch(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+$/);
      // Intl accepts the zone or throws RangeError.
      expect(() =>
        new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0),
      ).not.toThrow();
      expect(iso2).toMatch(/^[A-Z]{2}$/);
    }
  });
});
