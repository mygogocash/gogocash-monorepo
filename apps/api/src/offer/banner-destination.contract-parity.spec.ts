// Guards the deliberate duplication between the API's runtime banner-destination
// contract and the canonical @gogocash/contracts definition (#1412). The API's
// SWC runtime cannot load the source-consumed contracts package, so the registry
// lives twice — this spec turns silent drift into a red build.
//
// Drift here is not cosmetic: admin saves against the API's list and the customer
// app routes against the contracts list. A key in one and not the other is a
// banner that validates on save and dead-ends on tap.
import {
  BANNER_APP_DESTINATIONS as contractFixed,
  BANNER_APP_PARAM_DESTINATIONS as contractParam,
  BANNER_LINK_KINDS as contractKinds,
  DEFAULT_BANNER_LINK_KIND as contractDefaultKind,
  isBannerAppDestination as contractIsDestination,
} from '../../../../packages/contracts/src/index';
import {
  BANNER_APP_DESTINATION_KEYS,
  BANNER_APP_PARAM_DESTINATION_KEYS,
  BANNER_LINK_KINDS,
  DEFAULT_BANNER_LINK_KIND,
  isBannerAppDestination,
  isBannerLinkKind,
} from './banner-destination.contract';

describe('banner destination contract parity', () => {
  it('mirrors the link kinds and their default', () => {
    expect([...BANNER_LINK_KINDS]).toEqual([...contractKinds]);
    expect(DEFAULT_BANNER_LINK_KIND).toBe(contractDefaultKind);
    // Absent-means-external is the property that keeps every pre-#1412 banner
    // behaving exactly as it does today.
    expect(DEFAULT_BANNER_LINK_KIND).toBe('external');
  });

  it('mirrors every fixed destination key, in order', () => {
    expect([...BANNER_APP_DESTINATION_KEYS]).toEqual(
      contractFixed.map((entry) => entry.key),
    );
  });

  it('mirrors every parameterised destination key, in order', () => {
    expect([...BANNER_APP_PARAM_DESTINATION_KEYS]).toEqual(
      contractParam.map((entry) => entry.key),
    );
  });

  it('agrees with the contract on what is routable', () => {
    const cases = [
      ...contractFixed.map((entry) => entry.key),
      ...contractParam.map((entry) => `${entry.key}:abc123`),
      // Rejected on both sides: unknown key, param key with no id, empty,
      // a pasted URL, and a raw path an admin might try to type.
      'nope',
      'shop:',
      'shop',
      '',
      'https://app.gogocash.co/quest',
      '/quest',
    ];

    for (const value of cases) {
      expect(isBannerAppDestination(value)).toBe(contractIsDestination(value));
    }
  });

  it('rejects non-strings rather than throwing', () => {
    for (const value of [null, undefined, 42, {}, []]) {
      expect(isBannerAppDestination(value)).toBe(false);
      expect(isBannerLinkKind(value)).toBe(false);
    }
  });
});
