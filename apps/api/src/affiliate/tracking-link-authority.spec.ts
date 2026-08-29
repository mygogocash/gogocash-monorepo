import { isInvolveTrackingUrl } from 'src/involve/involve-tracking-hop';

import {
  INVOLVE_TRUSTED_TRACKING_HOSTS,
  isTrustedInvolveTrackingLink,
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
});
