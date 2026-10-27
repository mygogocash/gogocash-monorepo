import { isInvolveTrackingUrl } from 'src/involve/involve-tracking-hop';

import {
  IMPACT_TRUSTED_TRACKING_HOSTS,
  INVOLVE_TRUSTED_TRACKING_HOSTS,
  isAccesstradeTrackingLink,
  isTrustedImpactTrackingLink,
  isTrustedInvolveTrackingLink,
  isTrustedOptimiseTrackingLink,
} from './tracking-link-authority';

describe('INVOLVE_TRUSTED_TRACKING_HOSTS (#2155)', () => {
  const originalEnv = process.env.INVOLVE_TRACKING_HOSTS;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.INVOLVE_TRACKING_HOSTS;
    else process.env.INVOLVE_TRACKING_HOSTS = originalEnv;
  });

  it('pins the catalogue-evidenced set so adding a host is a reviewed change', () => {
    expect([...INVOLVE_TRUSTED_TRACKING_HOSTS].sort()).toEqual(
      [
        'invol.co',
        'invl.app',
        'invl.io',
        'invl.me',
        'invl.us',
        'invle.co',
        'miniurl.app',
      ].sort(),
    );
  });

  it.each([...INVOLVE_TRUSTED_TRACKING_HOSTS])(
    'trusts %s on mint and hop without INVOLVE_TRACKING_HOSTS',
    (host) => {
      delete process.env.INVOLVE_TRACKING_HOSTS;
      const url = `https://${host}/aff_c?offer_id=5043`;
      expect(isTrustedInvolveTrackingLink(url)).toBe(true);
      expect(isInvolveTrackingUrl(url)).toBe(true);
    },
  );

  it('rejects suffix-spoof hosts that are not the registrable Involve domain', () => {
    delete process.env.INVOLVE_TRACKING_HOSTS;
    expect(
      isTrustedInvolveTrackingLink('https://invol.co.attacker.example/x'),
    ).toBe(false);
    expect(isInvolveTrackingUrl('https://invol.co.attacker.example/x')).toBe(
      false,
    );
    expect(
      isTrustedInvolveTrackingLink('https://miniurl.app.attacker.example/x'),
    ).toBe(false);
  });

  it('trusts a host written with a trailing dot, which names the same host', () => {
    delete process.env.INVOLVE_TRACKING_HOSTS;
    expect(isTrustedInvolveTrackingLink('https://invl.me./x')).toBe(true);
  });
});

describe('IMPACT_TRUSTED_TRACKING_HOSTS', () => {
  const originalEnv = process.env.IMPACT_TRACKING_HOSTS;

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.IMPACT_TRACKING_HOSTS;
    else process.env.IMPACT_TRACKING_HOSTS = originalEnv;
  });

  it('pins the catalogue-evidenced set for Impact tracking hosts', () => {
    expect([...IMPACT_TRUSTED_TRACKING_HOSTS].sort()).toEqual(
      ['7eer.net', 'evyy.net', 'impact.com', 'pxf.io', 'sjv.io'].sort(),
    );
  });

  it.each([...IMPACT_TRUSTED_TRACKING_HOSTS])(
    'trusts %s on mint without IMPACT_TRACKING_HOSTS',
    (host) => {
      delete process.env.IMPACT_TRACKING_HOSTS;
      const url = `https://${host}/c/6999675/1234/5678`;
      expect(isTrustedImpactTrackingLink(url)).toBe(true);
    },
  );

  it('rejects suffix-spoof hosts that are not the registrable domain', () => {
    delete process.env.IMPACT_TRACKING_HOSTS;
    expect(
      isTrustedImpactTrackingLink('https://sjv.io.attacker.example/x'),
    ).toBe(false);
    expect(
      isTrustedImpactTrackingLink('https://impact.com.attacker.example/x'),
    ).toBe(false);
  });
});

describe('isAccesstradeTrackingLink (#3808)', () => {
  const originalEnv = process.env.ACCESSTRADE_TRACKING_HOSTS;

  beforeEach(() => {
    delete process.env.ACCESSTRADE_TRACKING_HOSTS;
  });

  afterEach(() => {
    if (originalEnv === undefined)
      delete process.env.ACCESSTRADE_TRACKING_HOSTS;
    else process.env.ACCESSTRADE_TRACKING_HOSTS = originalEnv;
  });

  it.each([
    'https://atth.me/x',
    'https://ATTH.ME/x',
    'https://atth.me./x',
    'https://click.accesstrade.in.th/x',
    'https://www.asean-accesstrade.net/x',
  ])('is true for %s', (link) => {
    expect(isAccesstradeTrackingLink(link)).toBe(true);
  });

  it.each([
    'https://atth.me.evil.com/x',
    'https://evilatth.me/x',
    'https://invl.me/x',
    // Only one trailing dot names the same host; a second one does not.
    'https://atth.me../x',
  ])('is false for %s', (link) => {
    expect(isAccesstradeTrackingLink(link)).toBe(false);
  });

  it.each([42, null, undefined, ''])('is false for %p', (value) => {
    expect(isAccesstradeTrackingLink(value)).toBe(false);
  });

  it('reads an ops-configured host written with a trailing dot as the bare host', () => {
    process.env.ACCESSTRADE_TRACKING_HOSTS = 'track.partner.example.';
    expect(isAccesstradeTrackingLink('https://track.partner.example/x')).toBe(
      true,
    );
  });
});

describe('isTrustedOptimiseTrackingLink (#3054)', () => {
  const originalEnv = process.env.OPTIMISE_TRACKING_HOSTS;

  beforeEach(() => {
    delete process.env.OPTIMISE_TRACKING_HOSTS;
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.OPTIMISE_TRACKING_HOSTS;
    else process.env.OPTIMISE_TRACKING_HOSTS = originalEnv;
  });

  it.each([
    'https://clk.omgt1.com/member-link',
    'https://omguk.com/c/1',
    'https://omgrefer.com/x',
  ])('trusts the Optimise tracking host in %s', (link) => {
    expect(isTrustedOptimiseTrackingLink(link)).toBe(true);
  });

  it('rejects a suffix-spoof of an Optimise host', () => {
    expect(
      isTrustedOptimiseTrackingLink(
        'https://omgt1.com.attacker.example/c/member',
      ),
    ).toBe(false);
  });

  it('trusts the offer tracking link when the caller passes it', () => {
    expect(
      isTrustedOptimiseTrackingLink(
        'https://track.example.net/c/1',
        'https://track.example.net/offer',
      ),
    ).toBe(true);
  });
});
