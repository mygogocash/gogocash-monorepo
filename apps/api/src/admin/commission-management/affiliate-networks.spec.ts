import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  listAffiliateNetworks,
  sourceForAffiliateNetwork,
} from './affiliate-networks';

describe('affiliate-networks', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  describe('sourceForAffiliateNetwork', () => {
    it("given 'accesstrade' > then maps to the 'accesstrade' offer source", () => {
      expect(sourceForAffiliateNetwork('accesstrade')).toBe('accesstrade');
    });

    it("given 'involve_asia' > then still maps to 'involve'", () => {
      expect(sourceForAffiliateNetwork('involve_asia')).toBe('involve');
    });

    it('given an unknown network > then returns null', () => {
      expect(sourceForAffiliateNetwork('mystery')).toBeNull();
    });
  });

  describe('listAffiliateNetworks > accesstrade connected flag', () => {
    // The Accesstrade provider authenticates with username+password (the
    // provisioning flow), so the panel's "connected" flag must reflect those —
    // not the legacy ACCESSTRADE_API_KEY — or the panel and provider disagree.
    const accesstrade = () =>
      listAffiliateNetworks().find((n) => n.id === 'accesstrade');

    it('given username AND password AND site id set > then accesstrade is connected', () => {
      process.env.ACCESSTRADE_USERNAME = 'pub@gogocash.co';
      process.env.ACCESSTRADE_PASSWORD = 'secret';
      process.env.ACCESSTRADE_SITE_ID = '123456';

      expect(accesstrade()?.connected).toBe(true);
    });

    it('given username and password but no site id > then accesstrade is not connected', () => {
      process.env.ACCESSTRADE_USERNAME = 'pub@gogocash.co';
      process.env.ACCESSTRADE_PASSWORD = 'secret';
      delete process.env.ACCESSTRADE_SITE_ID;

      expect(accesstrade()?.connected).toBe(false);
    });

    it('given only one of username/password > then accesstrade is not connected', () => {
      process.env.ACCESSTRADE_USERNAME = 'pub@gogocash.co';
      delete process.env.ACCESSTRADE_PASSWORD;

      expect(accesstrade()?.connected).toBe(false);
    });

    it('given neither credential > then accesstrade is not connected', () => {
      delete process.env.ACCESSTRADE_USERNAME;
      delete process.env.ACCESSTRADE_PASSWORD;

      expect(accesstrade()?.connected).toBe(false);
    });
  });

  describe('listAffiliateNetworks > optimise connected flag', () => {
    const optimise = () =>
      listAffiliateNetworks().find((n) => n.id === 'optimise');

    it('given API key without contact id > then optimise is not connected', () => {
      process.env.OPTIMISE_API_KEY = 'live-key';
      delete process.env.OPTIMISE_CONTACT_ID;

      expect(optimise()?.connected).toBe(false);
    });

    it('given API key AND contact id > then optimise is connected', () => {
      process.env.OPTIMISE_API_KEY = 'live-key';
      process.env.OPTIMISE_CONTACT_ID = 'pub-contact-1';

      expect(optimise()?.connected).toBe(true);
    });
  });
});

describe('Asia affiliate inventory (#2512)', () => {
  const inventory = readFileSync(
    path.resolve(
      __dirname,
      '../../../../../knowledge/cashback/affiliate-networks.md',
    ),
    'utf8',
  );

  it('lists every registry network by Offer.source and admin id', () => {
    expect(inventory).toContain('`involve`');
    expect(inventory).toContain('`involve_asia`');
    expect(inventory).toContain('`optimise`');
    expect(inventory).toContain('`accesstrade`');
    expect(inventory).toContain('`impact`');
    expect(
      listAffiliateNetworks()
        .map((n) => n.id)
        .sort(),
    ).toEqual(['accesstrade', 'impact', 'involve_asia', 'optimise'].sort());
  });

  it('names env vars and forbids pasting secrets', () => {
    expect(inventory).toContain('INVOLVE_SECRET');
    expect(inventory).toContain('OPTIMISE_API_KEY');
    expect(inventory).toContain('ACCESSTRADE_USERNAME');
    expect(inventory).toContain('IMPACT_ACCOUNT_SID');
    expect(inventory).toContain(
      'Credentials stay in the team password manager',
    );
    expect(inventory).not.toMatch(/password\s*[:=]\s*['"][^'"]{8,}/i);
    expect(inventory).not.toMatch(/sk_live_|rk_live_|AKIA[0-9A-Z]{16}/);
  });

  it('does not invent a fifth live Offer.source', () => {
    expect(inventory).toContain('Do not add Awin, CJ, Admitad');
    expect(inventory).toContain('#2508');
  });
});
