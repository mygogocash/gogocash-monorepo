import { trackingLinkMatches } from './tracking-link-match';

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
