import {
  InvolveAffiliateProvider,
  involveTermsObservations,
  stampInvolveSyncApproval,
} from './involve.provider';

describe('InvolveAffiliateProvider', () => {
  let involveService: {
    findAll: jest.Mock;
    createAffiliate: jest.Mock;
    findOfferByOfferId: jest.Mock;
    readCachedDestinationForUser: jest.Mock;
  };
  let programmeRules: { recordPartnerTerms: jest.Mock };
  let provider: InvolveAffiliateProvider;
  const originalSecret = process.env.INVOLVE_SECRET;

  beforeEach(() => {
    involveService = {
      findAll: jest.fn(),
      createAffiliate: jest.fn(),
      findOfferByOfferId: jest.fn(),
      readCachedDestinationForUser: jest.fn(),
    };
    programmeRules = {
      recordPartnerTerms: jest.fn().mockResolvedValue({ failed: false }),
    };
    provider = new InvolveAffiliateProvider(
      involveService as never,
      programmeRules as never,
    );
  });

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.INVOLVE_SECRET;
    } else {
      process.env.INVOLVE_SECRET = originalSecret;
    }
    jest.clearAllMocks();
  });

  it("source > is 'involve'", () => {
    expect(provider.source).toBe('involve');
  });

  describe('isEnabled', () => {
    it('isEnabled > given INVOLVE_SECRET set > then true', () => {
      process.env.INVOLVE_SECRET = 'a-secret-value';
      expect(provider.isEnabled()).toBe(true);
    });

    it('isEnabled > given INVOLVE_SECRET unset > then false', () => {
      delete process.env.INVOLVE_SECRET;
      expect(provider.isEnabled()).toBe(false);
    });
  });

  describe('syncOffers', () => {
    it('syncOffers > given offers > then delegates to findAll and reports the upserted count', async () => {
      involveService.findAll.mockResolvedValue([
        { offer_id: 1 },
        { offer_id: 2 },
        { offer_id: 3 },
      ]);

      const result = await provider.syncOffers();

      expect(involveService.findAll).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ upserted: 3 });
    });

    it('syncOffers > given findAll returns a non-array > then upserted is 0', async () => {
      involveService.findAll.mockResolvedValue(undefined);

      const result = await provider.syncOffers();

      expect(result).toEqual({ upserted: 0 });
      expect(programmeRules.recordPartnerTerms).toHaveBeenCalledWith(
        'involve',
        [],
      );
    });

    it('syncOffers > #3130 slice D > records each programme terms text after the sync', async () => {
      involveService.findAll.mockResolvedValue([
        {
          offer_id: 4648,
          offer_name: 'Lazada TH',
          description: 'Prohibited Promotion Methods: Cashback',
        },
        { offer_id: 'not-a-number', description: 'x' },
        { offer_id: 3337, offer_name: 'B2S' },
      ]);

      await expect(provider.syncOffers()).resolves.toEqual({ upserted: 3 });

      expect(programmeRules.recordPartnerTerms).toHaveBeenCalledTimes(1);
      expect(programmeRules.recordPartnerTerms).toHaveBeenCalledWith(
        'involve',
        [
          {
            programme_id: '4648',
            programme_name: 'Lazada TH',
            text: 'Prohibited Promotion Methods: Cashback',
          },
          { programme_id: '3337', programme_name: 'B2S', text: '' },
        ],
      );
    });

    it('syncOffers > given the sync fails > then no terms are recorded', async () => {
      involveService.findAll.mockRejectedValue(new Error('upstream down'));

      await expect(provider.syncOffers()).rejects.toThrow('upstream down');
      expect(programmeRules.recordPartnerTerms).not.toHaveBeenCalled();
    });

    describe('#3112 S2/S3', () => {
      it('passes the daily run options to findAll', async () => {
        involveService.findAll.mockResolvedValue([]);

        await provider.syncOffers({ keepPayoutCap: true });

        expect(involveService.findAll).toHaveBeenCalledWith({
          keepPayoutCap: true,
        });
      });

      it('runs the auto-return with this sync list, after the terms are recorded', async () => {
        const order: string[] = [];
        programmeRules.recordPartnerTerms.mockImplementation(async () => {
          order.push('terms');
          return { failed: false };
        });
        const autoReturn = {
          returnRelistedInvolve: jest.fn(async () => {
            order.push('auto-return');
            return {};
          }),
        };
        const rows = [{ offer_id: 3317 }];
        involveService.findAll.mockResolvedValue(rows);
        const withAutoReturn = new InvolveAffiliateProvider(
          involveService as never,
          programmeRules as never,
          autoReturn as never,
        );

        await expect(withAutoReturn.syncOffers()).resolves.toEqual({
          upserted: 1,
        });

        expect(autoReturn.returnRelistedInvolve).toHaveBeenCalledWith(rows);
        expect(order).toEqual(['terms', 'auto-return']);
      });

      it('never runs the auto-return when the sync fails', async () => {
        const autoReturn = { returnRelistedInvolve: jest.fn() };
        involveService.findAll.mockRejectedValue(new Error('upstream down'));
        const withAutoReturn = new InvolveAffiliateProvider(
          involveService as never,
          programmeRules as never,
          autoReturn as never,
        );

        await expect(withAutoReturn.syncOffers()).rejects.toThrow();
        expect(autoReturn.returnRelistedInvolve).not.toHaveBeenCalled();
      });

      // #3884 slice 2: the auto-live step runs last, after the auto-return.
      it('runs the auto-live step after the auto-return, with this sync list', async () => {
        const order: string[] = [];
        programmeRules.recordPartnerTerms.mockImplementation(async () => {
          order.push('terms');
          return { failed: false };
        });
        const autoReturn = {
          returnRelistedInvolve: jest.fn(async () => {
            order.push('auto-return');
            return {};
          }),
        };
        const autoLive = {
          goLiveApprovedInvolve: jest.fn(async () => {
            order.push('auto-live');
            return {};
          }),
        };
        const rows = [{ offer_id: 3317 }];
        involveService.findAll.mockResolvedValue(rows);
        const withAutoLive = new InvolveAffiliateProvider(
          involveService as never,
          programmeRules as never,
          autoReturn as never,
          autoLive as never,
        );

        await expect(withAutoLive.syncOffers()).resolves.toEqual({
          upserted: 1,
        });

        expect(autoLive.goLiveApprovedInvolve).toHaveBeenCalledWith([
          {
            offer_id: 3317,
            application_status: 'Approved',
            offer_status: 'Active',
          },
        ]);
        expect(order).toEqual(['terms', 'auto-return', 'auto-live']);
      });

      it('never runs the auto-live step when the sync fails', async () => {
        const autoLive = { goLiveApprovedInvolve: jest.fn() };
        involveService.findAll.mockRejectedValue(new Error('upstream down'));
        const withAutoLive = new InvolveAffiliateProvider(
          involveService as never,
          programmeRules as never,
          undefined,
          autoLive as never,
        );

        await expect(withAutoLive.syncOffers()).rejects.toThrow();
        expect(autoLive.goLiveApprovedInvolve).not.toHaveBeenCalled();
      });
    });
  });

  describe('involveTermsObservations', () => {
    it('skips rows without a usable offer id and non-object rows', () => {
      expect(
        involveTermsObservations([
          null,
          'x',
          { offer_id: 0 },
          { offer_id: -1, description: 'a' },
          { offer_id: '12', description: 'b' },
        ]),
      ).toEqual([{ programme_id: '12', programme_name: null, text: 'b' }]);
    });
  });

  describe('stampInvolveSyncApproval (#3884 slice 2b)', () => {
    it('fills Approved and Active only when the list row omitted them', () => {
      expect(
        stampInvolveSyncApproval([
          { offer_id: 1 },
          {
            offer_id: 2,
            application_status: 'Pending',
            offer_status: 'Paused',
          },
          null,
          'x',
        ]),
      ).toEqual([
        {
          offer_id: 1,
          application_status: 'Approved',
          offer_status: 'Active',
        },
        {
          offer_id: 2,
          application_status: 'Pending',
          offer_status: 'Paused',
        },
        null,
        'x',
      ]);
    });

    it('does not mutate the original sync rows', () => {
      const rows = [{ offer_id: 9 }];
      stampInvolveSyncApproval(rows);
      expect(rows).toEqual([{ offer_id: 9 }]);
    });
  });

  describe('mintTrackingLink', () => {
    it('mintTrackingLink > given a targetUrl > then passes exact args to createAffiliate and normalizes the return', async () => {
      involveService.createAffiliate.mockResolvedValue({
        deeplink: 'https://track.example/xyz',
      });

      const result = await provider.mintTrackingLink({
        userId: 'user-1',
        offerId: 1001,
        merchantId: 500,
        targetUrl: 'https://shop.example/product',
      });

      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        {
          offer_id: 1001,
          merchant_id: 500,
          deeplink: 'https://shop.example/product',
        },
        'user-1',
      );
      expect(result).toEqual({ deeplink: 'https://track.example/xyz' });
    });

    it('mintTrackingLink > given no targetUrl > then passes an empty deeplink string', async () => {
      involveService.createAffiliate.mockResolvedValue({
        deeplink: 'https://track.example/abc',
      });

      await provider.mintTrackingLink({
        userId: 'user-2',
        offerId: 7,
        merchantId: 8,
      });

      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        { offer_id: 7, merchant_id: 8, deeplink: '' },
        'user-2',
      );
    });

    it('mintTrackingLink > given a Shop now page destination > then passes the page marker to createAffiliate', async () => {
      involveService.createAffiliate.mockResolvedValue({
        deeplink: 'https://track.example/page',
      });

      await provider.mintTrackingLink({
        userId: 'user-3',
        offerId: 1,
        merchantId: 2,
        targetUrl: 'https://shop.example/shop/now',
        shopNowPage: true,
      });

      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        {
          offer_id: 1,
          merchant_id: 2,
          deeplink: 'https://shop.example/shop/now',
        },
        'user-3',
        { shopNowPage: true },
      );
    });

    it('mintTrackingLink > given a doc without a deeplink field > then normalizes to an empty string', async () => {
      involveService.createAffiliate.mockResolvedValue({});

      const result = await provider.mintTrackingLink({
        userId: 'u',
        offerId: 1,
        merchantId: 2,
      });

      expect(result).toEqual({ deeplink: '' });
    });
  });

  it('trusts only the catalog tracking authority for a minted Involve link', () => {
    expect(
      provider.isTrustedTrackingLink(
        'https://go.invol.co/member-link',
        'https://invol.co/campaign',
      ),
    ).toBe(true);
    expect(
      provider.isTrustedTrackingLink(
        'https://invol.co.attacker.example/member-link',
        'https://invol.co/campaign',
      ),
    ).toBe(false);
  });

  describe('readCachedDestinationLink (#3054 review round 2)', () => {
    it('readCachedDestinationLink > given a cached row for the destination > then reads it through the observe-only service read and keeps its tap recorder', async () => {
      const recordTap = jest.fn();
      involveService.readCachedDestinationForUser.mockResolvedValue({
        deeplink: 'https://go.invol.co/legacy',
        recordTap,
      });

      const result = await provider.readCachedDestinationLink({
        userId: 'user-4',
        offerId: 1,
        merchantId: 2,
        targetUrl: 'https://shop.example/shop/now',
      });

      expect(involveService.readCachedDestinationForUser).toHaveBeenCalledWith(
        {
          offer_id: 1,
          merchant_id: 2,
          deeplink: 'https://shop.example/shop/now',
        },
        'user-4',
      );
      expect(result).toEqual({
        deeplink: 'https://go.invol.co/legacy',
        recordTap,
      });
    });

    it('readCachedDestinationLink > given nothing cached > then resolves null', async () => {
      involveService.readCachedDestinationForUser.mockResolvedValue(null);

      await expect(
        provider.readCachedDestinationLink({
          userId: 'user-5',
          offerId: 1,
          merchantId: 2,
        }),
      ).resolves.toBeNull();
    });
  });

  describe('refreshOffer', () => {
    it('refreshOffer > given a live offer > then builds the {commissions, tracking_link, commission_tracking} patch', async () => {
      involveService.findOfferByOfferId.mockResolvedValue({
        commissions: [{ Commission: '7%' }],
        tracking_link: 'https://track.example/live',
        commission_tracking: 'CPS',
      });

      const patch = await provider.refreshOffer({ offer_id: 1001 });

      expect(involveService.findOfferByOfferId).toHaveBeenCalledWith(1001);
      expect(patch).toEqual({
        commissions: [{ Commission: '7%' }],
        tracking_link: 'https://track.example/live',
        commission_tracking: 'CPS',
      });
    });

    it('refreshOffer > given surfaceRequestErrors > then asks the lookup to throw on a request error (#2881)', async () => {
      involveService.findOfferByOfferId.mockRejectedValue(
        new Error('Failed to get offers'),
      );

      await expect(
        provider.refreshOffer(
          { offer_id: 1001 },
          { surfaceRequestErrors: true },
        ),
      ).rejects.toThrow('Failed to get offers');
      expect(involveService.findOfferByOfferId).toHaveBeenCalledWith(1001, {
        throwOnRequestError: true,
      });
    });

    it('refreshOffer > given the live lookup returns null > then returns null', async () => {
      involveService.findOfferByOfferId.mockResolvedValue(null);

      expect(await provider.refreshOffer({ offer_id: 1001 })).toBeNull();
    });

    it('refreshOffer > given no patchable fields > then returns null (never an empty patch)', async () => {
      involveService.findOfferByOfferId.mockResolvedValue({
        some_other_field: 'x',
      });

      expect(await provider.refreshOffer({ offer_id: 1001 })).toBeNull();
    });

    // Defence in depth at the seam where the write happens. The caller
    // (commission-management mergePartnerFeed) PERSISTS this patch onto the
    // stored offer, so a row belonging to a different merchant would overwrite
    // one brand's commissions AND tracking_link with another's. InvolveService
    // now guards identity too; this guard means a future regression there — or
    // any new Involve lookup path — still cannot corrupt brand data.
    it('refreshOffer > given the refreshed row is a different offer > then returns null instead of a cross-merchant patch', async () => {
      involveService.findOfferByOfferId.mockResolvedValue({
        offer_id: 999,
        commissions: [{ Commission: '2.80%' }],
        tracking_link: 'https://track.example/wrong-merchant',
        commission_tracking: 'CPS',
      });

      expect(await provider.refreshOffer({ offer_id: 1001 })).toBeNull();
    });

    it('refreshOffer > given the refreshed row is the requested offer > then builds the patch', async () => {
      involveService.findOfferByOfferId.mockResolvedValue({
        offer_id: 1001,
        commissions: [{ Commission: '6.50%' }],
        tracking_link: 'https://track.example/right-merchant',
        commission_tracking: 'CPS',
      });

      expect(await provider.refreshOffer({ offer_id: 1001 })).toEqual({
        commissions: [{ Commission: '6.50%' }],
        tracking_link: 'https://track.example/right-merchant',
        commission_tracking: 'CPS',
      });
    });

    it('refreshOffer > given an empty tracking_link > then omits it from the patch', async () => {
      involveService.findOfferByOfferId.mockResolvedValue({
        commissions: [{ Commission: '5%' }],
        tracking_link: '',
        commission_tracking: 'CPS',
      });

      const patch = await provider.refreshOffer({ offer_id: 1001 });

      expect(patch).toEqual({
        commissions: [{ Commission: '5%' }],
        commission_tracking: 'CPS',
      });
      expect(patch).not.toHaveProperty('tracking_link');
    });

    // #1331 — seed-once: the affiliate tracking URL is admin-owned once set. A
    // commission "fetch best" (mergePartnerFeed -> refreshOffer -> $set patch)
    // must refresh the RATE without reverting an operator's manual link. This is
    // the exact regression that hit every managed source (only Shopee, being
    // source:'manual', was exempt).
    it('refreshOffer > given the stored offer already has a tracking_link > then refreshes commissions but omits tracking_link', async () => {
      involveService.findOfferByOfferId.mockResolvedValue({
        offer_id: 1001,
        commissions: [{ Commission: '9%' }],
        tracking_link: 'https://track.example/partner-canonical',
        commission_tracking: 'CPS',
      });

      const patch = await provider.refreshOffer({
        offer_id: 1001,
        tracking_link: 'https://invl.me/admin-set',
      });

      expect(patch).toEqual({
        commissions: [{ Commission: '9%' }],
        commission_tracking: 'CPS',
      });
      expect(patch).not.toHaveProperty('tracking_link');
    });
  });
});
