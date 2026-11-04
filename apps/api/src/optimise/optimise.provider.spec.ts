import { OptimiseAffiliateProvider } from './optimise.provider';

const makeService = () => ({
  syncOffers: jest.fn(),
  createTrackingLink: jest.fn(),
  findOfferByOfferId: jest.fn(),
});

const makeAutoReturn = () => ({
  returnRelistedOptimise: jest.fn().mockResolvedValue({
    enabled: false,
    candidates: 0,
    returned: [],
    wouldReturn: [],
    kept: [],
    returnedUnreviewed: [],
  }),
});

describe('OptimiseAffiliateProvider', () => {
  const OLD = process.env.OPTIMISE_API_KEY;
  const OLD_CONTACT = process.env.OPTIMISE_CONTACT_ID;
  const OLD_TRACKING_HOSTS = process.env.OPTIMISE_TRACKING_HOSTS;
  afterEach(() => {
    if (OLD == null) delete process.env.OPTIMISE_API_KEY;
    else process.env.OPTIMISE_API_KEY = OLD;
    if (OLD_CONTACT == null) delete process.env.OPTIMISE_CONTACT_ID;
    else process.env.OPTIMISE_CONTACT_ID = OLD_CONTACT;
    if (OLD_TRACKING_HOSTS == null) delete process.env.OPTIMISE_TRACKING_HOSTS;
    else process.env.OPTIMISE_TRACKING_HOSTS = OLD_TRACKING_HOSTS;
    jest.clearAllMocks();
  });

  it('accepts documented or reviewed Optimise redirect hosts across campaign hosts', () => {
    const provider = new OptimiseAffiliateProvider(makeService() as never);
    process.env.OPTIMISE_TRACKING_HOSTS = 'track.optimisemedia.com';

    expect(
      provider.isTrustedTrackingLink(
        'https://clk.omgt1.com/c/member',
        'https://campaign.example/1001',
      ),
    ).toBe(true);
    expect(
      provider.isTrustedTrackingLink(
        'https://track.optimisemedia.com/c/member',
        'https://campaign.example/1001',
      ),
    ).toBe(true);
    expect(
      provider.isTrustedTrackingLink(
        'https://omgt1.com.attacker.example/c/member',
        'https://campaign.example/1001',
      ),
    ).toBe(false);
  });

  it('reports source optimise', () => {
    const provider = new OptimiseAffiliateProvider(makeService() as never);
    expect(provider.source).toBe('optimise');
  });

  describe('isEnabled', () => {
    it('is enabled only when API key AND contact id are both set', () => {
      const provider = new OptimiseAffiliateProvider(makeService() as never);

      process.env.OPTIMISE_API_KEY = 'live-key';
      process.env.OPTIMISE_CONTACT_ID = 'pub-contact-1';
      expect(provider.isEnabled()).toBe(true);

      delete process.env.OPTIMISE_CONTACT_ID;
      expect(provider.isEnabled()).toBe(false);

      process.env.OPTIMISE_CONTACT_ID = 'pub-contact-1';
      process.env.OPTIMISE_API_KEY = '   ';
      expect(provider.isEnabled()).toBe(false);
    });
  });

  it('syncOffers delegates to the service and returns only upserted', async () => {
    const service = makeService();
    service.syncOffers.mockResolvedValue({
      upserted: 7,
      feedRows: [{ offer_id: 1 }],
    });
    const provider = new OptimiseAffiliateProvider(service as never);

    await expect(provider.syncOffers()).resolves.toEqual({ upserted: 7 });
    expect(service.syncOffers).toHaveBeenCalledTimes(1);
  });

  it('syncOffers > after the feed lands > runs the Optimise auto-return with that list (#3112)', async () => {
    const service = makeService();
    const feedRows = [{ offer_id: 1001 }, { offer_id: 1002 }];
    service.syncOffers.mockResolvedValue({ upserted: 2, feedRows });
    const autoReturn = makeAutoReturn();
    const provider = new OptimiseAffiliateProvider(
      service as never,
      autoReturn as never,
    );

    await expect(provider.syncOffers()).resolves.toEqual({ upserted: 2 });
    expect(autoReturn.returnRelistedOptimise).toHaveBeenCalledWith(feedRows);
  });

  it('syncOffers > without an auto-return injected > still returns upserted', async () => {
    const service = makeService();
    service.syncOffers.mockResolvedValue({
      upserted: 1,
      feedRows: [{ offer_id: 9 }],
    });
    const provider = new OptimiseAffiliateProvider(service as never);

    await expect(provider.syncOffers()).resolves.toEqual({ upserted: 1 });
  });

  describe('mintTrackingLink', () => {
    it('forwards the request and normalizes the doc to { deeplink }', async () => {
      const service = makeService();
      service.createTrackingLink.mockResolvedValue({
        deeplink: 'https://track/opt?uid=u1',
      });
      const provider = new OptimiseAffiliateProvider(service as never);

      await expect(
        provider.mintTrackingLink({
          userId: 'u1',
          offerId: 1001,
          merchantId: 778,
          targetUrl: 'https://acme.example',
        }),
      ).resolves.toEqual({ deeplink: 'https://track/opt?uid=u1' });
      expect(service.createTrackingLink).toHaveBeenCalledWith({
        userId: 'u1',
        offerId: 1001,
        merchantId: 778,
        targetUrl: 'https://acme.example',
      });
    });

    it('returns an empty deeplink when the service yields null', async () => {
      const service = makeService();
      service.createTrackingLink.mockResolvedValue(null);
      const provider = new OptimiseAffiliateProvider(service as never);

      await expect(
        provider.mintTrackingLink({ userId: 'u1', offerId: 1, merchantId: 2 }),
      ).resolves.toEqual({ deeplink: '' });
      // targetUrl defaults to '' when omitted.
      expect(service.createTrackingLink).toHaveBeenCalledWith({
        userId: 'u1',
        offerId: 1,
        merchantId: 2,
        targetUrl: '',
      });
    });
  });

  describe('refreshOffer', () => {
    it('given surfaceRequestErrors > then asks the lookup to throw on a request error (#2881)', async () => {
      const service = makeService();
      service.findOfferByOfferId.mockRejectedValue(new Error('upstream'));
      const provider = new OptimiseAffiliateProvider(service as never);

      await expect(
        provider.refreshOffer(
          { offer_id: 1001 },
          { surfaceRequestErrors: true },
        ),
      ).rejects.toThrow('upstream');
      expect(service.findOfferByOfferId).toHaveBeenCalledWith(1001, {
        throwOnRequestError: true,
      });
    });

    it('returns null when the live lookup misses', async () => {
      const service = makeService();
      service.findOfferByOfferId.mockResolvedValue(null);
      const provider = new OptimiseAffiliateProvider(service as never);

      await expect(
        provider.refreshOffer({ offer_id: 1001 }),
      ).resolves.toBeNull();
    });

    it('builds a patch of only the changed commercial fields', async () => {
      const service = makeService();
      service.findOfferByOfferId.mockResolvedValue({
        commissions: [{ commission: '6' }],
        tracking_link: 'https://track/opt/1001',
        commission_tracking: 'percentage',
      });
      const provider = new OptimiseAffiliateProvider(service as never);

      await expect(provider.refreshOffer({ offer_id: 1001 })).resolves.toEqual({
        commissions: [{ commission: '6' }],
        tracking_link: 'https://track/opt/1001',
        commission_tracking: 'percentage',
      });
    });

    it('returns null when nothing is patchable', async () => {
      const service = makeService();
      service.findOfferByOfferId.mockResolvedValue({ tracking_link: '' });
      const provider = new OptimiseAffiliateProvider(service as never);

      await expect(
        provider.refreshOffer({ offer_id: 1001 }),
      ).resolves.toBeNull();
    });
  });
});
