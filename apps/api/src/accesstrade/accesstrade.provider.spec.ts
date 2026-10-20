import { AccesstradeAffiliateProvider } from './accesstrade.provider';

const makeService = () => ({
  syncOffers: jest.fn(),
  createTrackingLink: jest.fn(),
  findOfferByOfferId: jest.fn(),
});

describe('AccesstradeAffiliateProvider', () => {
  const OLD = { ...process.env };
  afterEach(() => {
    process.env = { ...OLD };
    jest.clearAllMocks();
  });

  it('reports source accesstrade', () => {
    expect(
      new AccesstradeAffiliateProvider(makeService() as never).source,
    ).toBe('accesstrade');
  });

  describe('isEnabled', () => {
    it('requires username, password, AND site id (empty site id syncs /sites//campaigns)', () => {
      const provider = new AccesstradeAffiliateProvider(makeService() as never);

      process.env.ACCESSTRADE_USERNAME = 'pub@gogocash.co';
      process.env.ACCESSTRADE_PASSWORD = 'secret';
      process.env.ACCESSTRADE_SITE_ID = '123456';
      expect(provider.isEnabled()).toBe(true);

      delete process.env.ACCESSTRADE_SITE_ID;
      expect(provider.isEnabled()).toBe(false);

      process.env.ACCESSTRADE_SITE_ID = '123456';
      delete process.env.ACCESSTRADE_PASSWORD;
      expect(provider.isEnabled()).toBe(false);

      process.env.ACCESSTRADE_PASSWORD = 'secret';
      process.env.ACCESSTRADE_USERNAME = '   ';
      expect(provider.isEnabled()).toBe(false);
    });
  });

  it('syncOffers delegates to the service', async () => {
    const service = makeService();
    service.syncOffers.mockResolvedValue({ upserted: 3 });
    const provider = new AccesstradeAffiliateProvider(service as never);
    await expect(provider.syncOffers()).resolves.toEqual({ upserted: 3 });
  });

  it('accepts documented or reviewed AccessTrade redirect hosts across campaign hosts', () => {
    const provider = new AccesstradeAffiliateProvider(makeService() as never);
    process.env.ACCESSTRADE_TRACKING_HOSTS = 'click.accesstrade.global';

    expect(
      provider.isTrustedTrackingLink(
        'https://atth.me/go/member',
        'https://campaign.example/42',
      ),
    ).toBe(true);
    expect(
      provider.isTrustedTrackingLink(
        'https://click.accesstrade.global/member',
        'https://campaign.example/42',
      ),
    ).toBe(true);
    expect(
      provider.isTrustedTrackingLink(
        'https://atth.me.attacker.example/go/member',
        'https://campaign.example/42',
      ),
    ).toBe(false);
  });

  it('mintTrackingLink normalizes the doc to { deeplink } and defaults targetUrl', async () => {
    const service = makeService();
    service.createTrackingLink.mockResolvedValue(null);
    const provider = new AccesstradeAffiliateProvider(service as never);

    await expect(
      provider.mintTrackingLink({ userId: 'u1', offerId: 42, merchantId: 42 }),
    ).resolves.toEqual({ deeplink: '' });
    expect(service.createTrackingLink).toHaveBeenCalledWith({
      userId: 'u1',
      offerId: 42,
      merchantId: 42,
      targetUrl: '',
    });
  });

  it('refreshOffer builds a patch of changed fields, null when nothing patchable', async () => {
    const service = makeService();
    const provider = new AccesstradeAffiliateProvider(service as never);

    service.findOfferByOfferId.mockResolvedValueOnce({
      commissions: [{ CPA_SALES: '6%' }],
      tracking_link: 'https://at/42',
    });
    await expect(provider.refreshOffer({ offer_id: 42 })).resolves.toEqual({
      commissions: [{ CPA_SALES: '6%' }],
      tracking_link: 'https://at/42',
    });

    service.findOfferByOfferId.mockResolvedValueOnce(null);
    await expect(provider.refreshOffer({ offer_id: 99 })).resolves.toBeNull();
  });

  it('refreshOffer > given surfaceRequestErrors > then asks the lookup to throw on a request error (#2881)', async () => {
    const service = makeService();
    const provider = new AccesstradeAffiliateProvider(service as never);
    service.findOfferByOfferId.mockRejectedValueOnce(new Error('upstream'));

    await expect(
      provider.refreshOffer({ offer_id: 42 }, { surfaceRequestErrors: true }),
    ).rejects.toThrow('upstream');
    expect(service.findOfferByOfferId).toHaveBeenLastCalledWith(42, {
      throwOnRequestError: true,
    });
  });
});
