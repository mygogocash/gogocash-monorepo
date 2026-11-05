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

  /**
   * #5549: manual links are stored as typed. The URL parser reads an http(s)
   * link with no, one or many slashes or backslashes after the scheme, and
   * gives a Unicode host as punycode, so the full rule matches these; the
   * pre-filter must keep them too.
   */
  it('keeps a stored link written without the two slashes, or with a Unicode host', () => {
    const pattern = trackingLinkHostPattern(pasted)!;
    for (const link of [
      'https:invl.me/aff_c?offer_id=5031',
      'https:/invl.me/aff_c?offer_id=5031',
      'https:\\\\invl.me/aff_c?offer_id=5031',
      'https:///invl.me/aff_c?offer_id=5031',
      'HTTPS:\\www.invl.me/aff_c?offer_id=5031',
      ' https:invl.me/aff_c?offer_id=5031',
    ]) {
      expect(trackingLinkMatches(link, pasted)).toBe(true);
      expect(pattern.test(link)).toBe(true);
    }

    const thaiPaste = 'https://xn--42c5b3a1dc8kd.com/go?id=7';
    const thai = trackingLinkHostPattern(thaiPaste)!;
    for (const link of [
      'https://ร้านค้า.com/go?id=7',
      'https:ร้านค้า.com/go?id=7',
      'https://www.ร้านค้า.com/go?id=7',
      'https://xn--42c5b3a1dc8kd.com/go?id=7',
    ]) {
      expect(trackingLinkMatches(link, thaiPaste)).toBe(true);
      expect(thai.test(link)).toBe(true);
    }
    // The paste typed with the Unicode host reads the same.
    expect(
      trackingLinkHostPattern('https://ร้านค้า.com/go?id=7')!.test(
        'https://xn--42c5b3a1dc8kd.com/go?id=7',
      ),
    ).toBe(true);
  });

  it('still leaves out a look-alike written without slashes', () => {
    const pattern = trackingLinkHostPattern(pasted)!;
    for (const link of [
      'https:invl.me.evil.com/aff_c',
      'https:evil.com/?u=https://invl.me/aff_c',
      'https:xinvl.me/aff_c',
      'javascript:invl.me/aff_c',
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
