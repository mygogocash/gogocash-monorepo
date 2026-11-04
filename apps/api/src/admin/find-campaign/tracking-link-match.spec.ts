import {
  trackingLinkHostPattern,
  trackingLinkMatches,
} from './tracking-link-match';

describe('trackingLinkMatches (#3890)', () => {
  it('matches when the paste adds tracking parameters', () => {
    expect(
      trackingLinkMatches(
        'https://invl.me/aff_c?offer_id=4242',
        'https://invl.me/aff_c?offer_id=4242&aff_sub=user_id:1',
      ),
    ).toBe(true);
  });

  it('does not match another campaign id on the same host', () => {
    expect(
      trackingLinkMatches(
        'https://invl.me/aff_c?offer_id=4242',
        'https://invl.me/aff_c?offer_id=9999',
      ),
    ).toBe(false);
  });

  it('ignores a trailing slash and a www host', () => {
    expect(
      trackingLinkMatches(
        'https://omgt1.com/c/1001',
        'https://www.omgt1.com/c/1001/?uid=1',
      ),
    ).toBe(true);
  });

  it('refuses a non-http paste', () => {
    expect(
      trackingLinkMatches(
        'https://invl.me/aff_c?offer_id=1',
        'javascript:alert(1)',
      ),
    ).toBe(false);
  });
});

/**
 * #5486 review: the manual-holder read narrows by this pattern before the
 * full rule runs, so it must never drop a stored link the full rule would
 * match (same host with or without www., any case, a port, a path, a query).
 */
describe('trackingLinkHostPattern (#5486)', () => {
  const pasted = 'https://www.invl.me/aff_c?offer_id=5031&aff_sub=1';

  it('keeps every stored link the full rule matches', () => {
    const pattern = trackingLinkHostPattern(pasted)!;
    const stored = [
      'https://invl.me/aff_c?offer_id=5031',
      'http://invl.me/aff_c?offer_id=5031',
      'https://www.invl.me/aff_c/?offer_id=5031',
      'HTTPS://WWW.INVL.ME/aff_c?offer_id=5031',
      '  https://invl.me/aff_c?offer_id=5031  ',
      'https://invl.me:443/aff_c?offer_id=5031',
      'https://invl.me/aff_c',
      'https://user@invl.me/aff_c?offer_id=5031',
      'https://invl.me\\aff_c?offer_id=5031',
    ];
    for (const link of stored) {
      expect(trackingLinkMatches(link, pasted)).toBe(true);
      expect(pattern.test(link)).toBe(true);
    }
  });

  it('leaves out other hosts, including look-alikes', () => {
    const pattern = trackingLinkHostPattern(pasted)!;
    for (const link of [
      'https://invl.me.evil.com/aff_c?offer_id=5031',
      'https://xinvl.me/aff_c?offer_id=5031',
      'https://invlXme/aff_c',
      'https://omgt1.com/c/5031',
      'ftp://invl.me/aff_c',
      'https://evil.com/?u=https://invl.me/aff_c',
      'https://invl.me@evil.com/aff_c',
    ]) {
      expect(pattern.test(link)).toBe(false);
    }
  });

  it('escapes the host, so its dots match only dots', () => {
    const pattern = trackingLinkHostPattern('https://a.b.co/x')!;
    expect(pattern.test('https://a.b.co/x')).toBe(true);
    expect(pattern.test('https://aXbXco/x')).toBe(false);
  });

  it('gives no pattern for a paste that is not an http(s) link', () => {
    expect(trackingLinkHostPattern('not a link')).toBeNull();
    expect(trackingLinkHostPattern('ftp://invl.me/x')).toBeNull();
    expect(trackingLinkHostPattern('')).toBeNull();
  });
});
