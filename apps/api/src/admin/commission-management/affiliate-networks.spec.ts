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
