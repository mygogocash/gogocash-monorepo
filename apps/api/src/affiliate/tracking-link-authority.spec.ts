import { isInvolveTrackingUrl } from 'src/involve/involve-tracking-hop';
import {
  INVOLVE_TRUSTED_TRACKING_HOSTS,
  isTrustedInvolveTrackingLink,
} from './tracking-link-authority';

/**
 * #2149 / #2154: the mint trust check trusted only `invol.co` and `invl.me`
 * while the tracking-hop classifier accepted `invl.app` too. That split refused
 * to mint 33 of 191 brands in any environment where `INVOLVE_TRACKING_HOSTS`
 * was unset. Both call sites now derive from one constant, so pin the set and
 * prove the two guards agree host for host.
 */
describe('INVOLVE_TRUSTED_TRACKING_HOSTS', () => {
  it('pins the catalogue-evidenced Involve redirect hosts', () => {
    expect([...INVOLVE_TRUSTED_TRACKING_HOSTS]).toEqual([
      'invol.co',
      'invl.me',
      'invl.app',
      'involve.asia',
    ]);
  });

  it('trusts a mint on invl.app, the host that used to be refused', () => {
    expect(
      isTrustedInvolveTrackingLink('https://invl.app/aff_c?offer_id=103949'),
    ).toBe(true);
  });

  it('rejects a suffix-spoof host that only ends with a trusted label', () => {
    expect(
      isTrustedInvolveTrackingLink('https://invl.app.attacker.example/aff_c'),
    ).toBe(false);
  });

  it('agrees with the tracking-hop classifier on every catalogue host', () => {
    for (const host of INVOLVE_TRUSTED_TRACKING_HOSTS) {
      const url = `https://${host}/aff_m?offer_id=1`;
      expect(isTrustedInvolveTrackingLink(url)).toBe(true);
      expect(isInvolveTrackingUrl(url)).toBe(true);
    }
  });
});
