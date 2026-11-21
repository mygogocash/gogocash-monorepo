import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { mapAccesstradeCampaignToOffer } from 'src/accesstrade/accesstrade.mappers';
import { AccesstradeAffiliateProvider } from 'src/accesstrade/accesstrade.provider';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoCommissionManagementAdapter } from './commission-management.mongo.adapter';
import { CommissionManagementService } from './commission-management.service';

/** A Vietnam country team (#5465). */
const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

describe('CommissionManagementService', () => {
  const offerModel = {
    find: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  };
  // Registry mock for the affiliate seam. Production injects the
  // AffiliateProviderRegistry in the 2nd constructor slot, and mergePartnerFeed
  // dispatches through registry.providerFor(source).refreshOffer(); the whole
  // suite constructs with this registry (not a bare involveService) so the
  // involve-behavior tests actually exercise the dispatch, not the
  // no-provider fallthrough.
  const registry = {
    providerFor: jest.fn(),
    enabledProviders: jest.fn(),
  };

  let service: CommissionManagementService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new CommissionManagementService(
      new MongoCommissionManagementAdapter(offerModel as any),
      registry as any,
    );
  });

  it('listBrands > given involve_asia network > filters offers by involve source', async () => {
    const lean = jest.fn().mockResolvedValue([
      {
        _id: '507f1f77bcf86cd799439011',
        merchant_id: 100,
        offer_id: 1001,
        offer_name: 'Shop A',
        offer_name_display: 'Shop A',
        currency: 'THB',
        commissions: [{ Commission: '5%' }],
        commission_store: 3.5,
        tracking_link: 'https://track.example/a',
        lookup_value: 'shop-a',
        source: 'involve',
      },
    ]);
    offerModel.find.mockReturnValue({
      sort: jest
        .fn()
        .mockReturnValue({ limit: jest.fn().mockReturnValue({ lean }) }),
    });

    const result = await service.listBrands('involve_asia');

    expect(offerModel.find).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'involve' }),
    );
    expect(result.data).toHaveLength(1);
    expect(result.data[0].affiliateNetworkId).toBe('involve_asia');
    expect(result.data[0].partnerRates).toEqual(['5%']);
  });

  it('fetchBest > given wrong network > rejects with BadRequest', async () => {
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 1001,
        offer_name: 'Shop A',
        source: 'involve',
        commissions: [{ Commission: '5%' }],
        currency: 'THB',
      }),
    });

    await expect(
      service.fetchBest(
        {
          offerId: '507f1f77bcf86cd799439011',
          affiliateNetworkId: 'optimise',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('fetchBest > given involve offer > returns best partner rate and suggested deeplink', async () => {
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 1001,
        offer_name: 'Shop A',
        offer_name_display: 'Shop A',
        lookup_value: 'shop-a',
        source: 'involve',
        commissions: [{ Commission: '6.5%' }],
        commission_store: 4,
        currency: 'THB',
        commission_tracking: 'CPS',
      }),
    });
    // Enabled involve provider whose live refresh yields nothing, so fetchBest
    // falls back to the offer's own stored commissions (6.5%). This genuinely
    // exercises the registry dispatch (providerFor -> refreshOffer), which the
    // old stale involveService mock silently skipped.
    registry.providerFor.mockReturnValue({
      source: 'involve',
      isEnabled: jest.fn().mockReturnValue(true),
      refreshOffer: jest.fn().mockResolvedValue(null),
    });

    const result = await service.fetchBest(
      {
        offerId: '507f1f77bcf86cd799439011',
        affiliateNetworkId: 'involve_asia',
      },
      HQ_ACCESS,
    );

    expect(result.bestRatePercent).toBe(6.5);
    // Keyed on `_id`, not `lookup_value` ('shop-a'): the latter is
    // operator-supplied and production holds offers carrying the tracking model
    // in it, which collapsed every such offer onto one URL.
    expect(result.suggestedDeeplink).toContain(
      'https://app.gogocash.co/shop/507f1f77bcf86cd799439011',
    );
    expect(result.suggestedDeeplink).not.toContain('gogocash.app/open');
    expect(result.affiliateNetworkId).toBe('involve_asia');
  });

  // #5125: fetch-best answers the partner rate only. Create Brand stores no
  // partner rate (`commissions: []`) and the member rate in `commission_store`.
  // The admin's Auto mode takes the fee off whatever comes back and saves the
  // result as the member rate, so answering with `commission_store` cut the
  // member rate again on every Auto + Save (5, then 3.5, then 2.45).
  it('fetchBest > given a manual brand with no partner rate and a 5% member rate > then returns no partner rate, never the member rate (#5125)', async () => {
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439013',
        offer_id: 117540797453839,
        offer_name: 'Manual Five - CPS',
        offer_name_display: 'Manual Five',
        source: 'manual',
        commissions: [],
        commission_store: 5,
        currency: 'THB',
        commission_tracking: 'CPS',
      }),
    });
    registry.providerFor.mockReturnValue({
      source: 'involve',
      isEnabled: jest.fn().mockReturnValue(true),
      refreshOffer: jest.fn().mockResolvedValue(null),
    });

    const result = await service.fetchBest(
      {
        offerId: '507f1f77bcf86cd799439013',
        affiliateNetworkId: 'involve_asia',
      },
      HQ_ACCESS,
    );

    expect(result.bestRatePercent).toBe(0);
    expect(result.partnerRates).toEqual([]);
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  // #5491: the partner rate exactly as the member-rate limit reads it, never
  // cut or rounded. The admin's Auto mode takes the fee off it once and cuts
  // the result, which is then the limit itself: 2.99 at a 30% fee. A rounded
  // 4.29 gave 3.00 (#5465), and the cut 4.28 put Auto 0.01 under the limit
  // for other rates (1.4286% gave 0.99 against 1.00).
  it('fetchBest > given a 4.2857% partner rate > answers 4.2857 exactly, never cut or rounded (#5491)', async () => {
    registry.providerFor.mockReturnValue({
      source: 'involve',
      isEnabled: jest.fn().mockReturnValue(true),
      refreshOffer: jest
        .fn()
        .mockResolvedValue({ commissions: [{ Commission: '4.2857%' }] }),
    });
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 1001,
        offer_name: 'Shop A',
        source: 'involve',
        countries_iso: ['TH'],
        commissions: [{ Commission: '5%' }],
        currency: 'THB',
      }),
    });

    const result = await service.fetchBest(
      {
        offerId: '507f1f77bcf86cd799439011',
        affiliateNetworkId: 'involve_asia',
      },
      HQ_ACCESS,
    );

    expect(result.bestRatePercent).toBe(4.2857);
    expect(result.partnerRates).toEqual(['4.2857%']);
  });

  // #5491: Get best rate and the member-rate limit read a partner's rows the
  // same way. "Up to 12%" is not a rate the limit can read, so the answer is
  // 4.2857, never the 12 that put Auto at 8.40 against a 2.99 limit.
  it('fetchBest > given partner rows [4.2857%, "Up to 12%"] > answers 4.2857, the rate the member-rate limit reads (#5491)', async () => {
    registry.providerFor.mockReturnValue({
      source: 'involve',
      isEnabled: jest.fn().mockReturnValue(true),
      refreshOffer: jest.fn().mockResolvedValue({
        commissions: [{ Commission: '4.2857%' }, { 'New users': 'Up to 12%' }],
      }),
    });
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 1001,
        offer_name: 'Shop A',
        source: 'involve',
        countries_iso: ['TH'],
        commissions: [{ Commission: '5%' }],
        currency: 'THB',
      }),
    });

    const result = await service.fetchBest(
      {
        offerId: '507f1f77bcf86cd799439011',
        affiliateNetworkId: 'involve_asia',
      },
      HQ_ACCESS,
    );

    expect(result.bestRatePercent).toBe(4.2857);
    expect(result.partnerRates).toEqual(['4.2857%', 'Up to 12%']);
  });

  /*
   * #5491 review (H1): the AccessTrade live item (accesstrade.mappers.spec.ts)
   * pays 5% of a sale and a fixed reward per click, which AccessTrade sends as
   * a plain number. Read as a percent, Get best rate answered 100 and Auto
   * suggested 70% at a 30% fee.
   */
  const AT_LIVE_ITEM = {
    id: 1115,
    name: 'DMM Point Shop',
    url: 'https://atth.me/x',
    currency: 'THB',
    highestRewardSummaries: [
      { type: 'CPA_SALES', reward: '5%' },
      { type: 'CPC', reward: 100 },
    ],
  };
  const atStoredOffer = (commissions: unknown[]) => ({
    _id: '507f1f77bcf86cd799439011',
    offer_id: 1115,
    offer_name: 'DMM Point Shop',
    source: 'accesstrade',
    countries_iso: ['TH'],
    currency: 'THB',
    commissions,
  });

  it('fetchBest > given AccessTrade rows on file with the fixed reward as AccessTrade sent it > answers 5, never 100 (#5491 review)', async () => {
    // AccessTrade off here: the answer comes from the rows on file.
    registry.providerFor.mockReturnValue(null);
    offerModel.findById.mockReturnValue({
      lean: jest
        .fn()
        .mockResolvedValue(
          atStoredOffer([{ CPA_SALES: '5%' }, { CPC: '100' }]),
        ),
    });

    const result = await service.fetchBest(
      {
        offerId: '507f1f77bcf86cd799439011',
        affiliateNetworkId: 'accesstrade',
      },
      HQ_ACCESS,
    );

    expect(result.bestRatePercent).toBe(5);
    expect(result.partnerRates).toEqual(['5%', '100']);
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  // #5491 review round 2 (L3): the mapper keeps a fixed reward as AccessTrade
  // sends it. Written as an amount (`THB 100`), a per-click reward became a
  // THB limit for members' cash plans and turned a Cashback above the
  // percent limit into "the partner pays fixed amounts".
  it('fetchBest > given the AccessTrade live item refreshed through its provider and mapper > answers 5 and saves the fixed reward as AccessTrade sent it (#5491 review)', async () => {
    const lookup = {
      findOfferByOfferId: jest
        .fn()
        .mockResolvedValue(mapAccesstradeCampaignToOffer(AT_LIVE_ITEM)),
    };
    const provider = new AccesstradeAffiliateProvider(lookup as never);
    jest.spyOn(provider, 'isEnabled').mockReturnValue(true);
    registry.providerFor.mockReturnValue(provider);
    offerModel.findById.mockReturnValue({
      lean: jest
        .fn()
        .mockResolvedValue(
          atStoredOffer([{ CPA_SALES: '5%' }, { CPC: '100' }]),
        ),
    });

    const result = await service.fetchBest(
      {
        offerId: '507f1f77bcf86cd799439011',
        affiliateNetworkId: 'accesstrade',
      },
      HQ_ACCESS,
    );

    expect(lookup.findOfferByOfferId).toHaveBeenCalledWith(1115);
    expect(result.bestRatePercent).toBe(5);
    expect(result.partnerRates).toEqual(['5%', '100']);
    expect(offerModel.updateOne).toHaveBeenCalledWith(
      { _id: '507f1f77bcf86cd799439011' },
      {
        $set: expect.objectContaining({
          commissions: [{ CPA_SALES: '5%' }, { CPC: '100' }],
        }),
      },
    );
  });

  // #5491 review round 2 (M1): before #5176 the Impact bulk import stored a
  // flat amount with no currency bare (`{ Commission: '5' }`), and those rows
  // keep that label. Impact writes a percent with its sign, so the amount is
  // no percent: Get best rate answers 0, as it did before #5491, never 5
  // (Auto 3.50 on a programme that pays a flat amount).
  it('fetchBest > given an Impact row the bulk import stored with a bare flat amount > answers 0, never 5 (#5491 review round 2)', async () => {
    // Impact off here: the answer comes from the rows on file.
    registry.providerFor.mockReturnValue(null);
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 99999,
        offer_name: 'OPPO',
        source: 'impact',
        countries_iso: ['TH'],
        currency: 'USD',
        commissions: [{ Commission: '5' }],
        commission_store: 0,
      }),
    });

    const result = await service.fetchBest(
      {
        offerId: '507f1f77bcf86cd799439011',
        affiliateNetworkId: 'impact',
      },
      HQ_ACCESS,
    );

    expect(result.bestRatePercent).toBe(0);
    expect(result.partnerRates).toEqual(['5']);
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  // #5465: both Commission page writes keep to the admin's own markets, by
  // the rule every program write takes (`assertOfferWritable`), before the
  // partner is asked or anything is written. The HTTP spec runs the routes
  // (commission-management-own-markets.http.spec.ts).
  it("fetchBest > given a country admin and another market's program > refuses before the partner is asked and writes nothing (#5465)", async () => {
    const refreshOffer = jest.fn();
    registry.providerFor.mockReturnValue({
      source: 'involve',
      isEnabled: jest.fn().mockReturnValue(true),
      refreshOffer,
    });
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 1001,
        offer_name: 'Shop A',
        source: 'involve',
        countries_iso: ['TH'],
        commissions: [{ Commission: '5%' }],
        currency: 'THB',
      }),
    });

    await expect(
      service.fetchBest(
        {
          offerId: '507f1f77bcf86cd799439011',
          affiliateNetworkId: 'involve_asia',
        },
        VN_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(refreshOffer).not.toHaveBeenCalled();
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  it("updateDeeplink > given a country admin and another market's program > refuses and writes nothing (#5465)", async () => {
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 1001,
        countries_iso: ['TH'],
      }),
    });

    await expect(
      service.updateDeeplink(
        {
          offerId: '507f1f77bcf86cd799439011',
          deeplink: 'https://app.gogocash.co/shop/elsewhere',
        },
        VN_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(offerModel.updateOne).not.toHaveBeenCalled();
  });

  it('updateDeeplink > given invalid offer id > throws NotFound', async () => {
    await expect(
      service.updateDeeplink(
        {
          offerId: 'not-valid',
          deeplink: 'https://gogocash.app/open/x',
        },
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updateDeeplink > given valid offer > persists app_deeplink', async () => {
    offerModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({
        _id: '507f1f77bcf86cd799439011',
        offer_id: 1001,
      }),
    });
    offerModel.updateOne.mockResolvedValue({ acknowledged: true });

    const result = await service.updateDeeplink(
      {
        offerId: '507f1f77bcf86cd799439011',
        deeplink: 'https://gogocash.app/open/shop-a?bestRate=5',
      },
      HQ_ACCESS,
    );

    expect(offerModel.updateOne).toHaveBeenCalledWith(
      { _id: '507f1f77bcf86cd799439011' },
      { $set: { app_deeplink: 'https://gogocash.app/open/shop-a?bestRate=5' } },
    );
    expect(result.success).toBe(true);
  });

  // New: mergePartnerFeed now dispatches through the affiliate provider seam
  // instead of calling InvolveService directly.
  describe('mergePartnerFeed dispatch (affiliate seam)', () => {
    let seamService: CommissionManagementService;

    beforeEach(() => {
      seamService = new CommissionManagementService(
        new MongoCommissionManagementAdapter(offerModel as any),
        registry as any,
      );
    });

    it('fetchBest > given an enabled provider for the network > then it refreshes via the registry and persists the returned patch', async () => {
      const provider = {
        source: 'involve',
        isEnabled: jest.fn().mockReturnValue(true),
        refreshOffer: jest.fn().mockResolvedValue({
          commissions: [{ Commission: '9%' }],
          tracking_link: 'https://track.example/fresh',
          commission_tracking: 'CPS',
        }),
      };
      registry.providerFor.mockReturnValue(provider);
      offerModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          offer_id: 1001,
          offer_name: 'Shop A',
          offer_name_display: 'Shop A',
          lookup_value: 'shop-a',
          source: 'involve',
          commissions: [{ Commission: '5%' }],
          currency: 'THB',
        }),
      });

      const result = await seamService.fetchBest(
        {
          offerId: '507f1f77bcf86cd799439011',
          affiliateNetworkId: 'involve_asia',
        },
        HQ_ACCESS,
      );

      expect(registry.providerFor).toHaveBeenCalledWith('involve');
      expect(provider.refreshOffer).toHaveBeenCalledTimes(1);
      expect(offerModel.updateOne).toHaveBeenCalledWith(
        { _id: '507f1f77bcf86cd799439011' },
        {
          $set: {
            commissions: [{ Commission: '9%' }],
            tracking_link: 'https://track.example/fresh',
            commission_tracking: 'CPS',
          },
        },
      );
      // Patch's 9% partner rate wins over the offer's stale 5%.
      expect(result.bestRatePercent).toBe(9);
    });

    it('fetchBest > never lets a provider refresh erase reviewed merchant domains', async () => {
      const provider = {
        source: 'involve',
        isEnabled: jest.fn().mockReturnValue(true),
        refreshOffer: jest.fn().mockResolvedValue({
          commissions: [{ Commission: '9%' }],
          merchant_domains: ['provider.example'],
        }),
      };
      registry.providerFor.mockReturnValue(provider);
      offerModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          offer_id: 1001,
          offer_name: 'Shop A',
          source: 'involve',
          commissions: [{ Commission: '5%' }],
          currency: 'THB',
        }),
      });

      await seamService.fetchBest(
        {
          offerId: '507f1f77bcf86cd799439011',
          affiliateNetworkId: 'involve_asia',
        },
        HQ_ACCESS,
      );

      const [, update] = offerModel.updateOne.mock.calls[0];
      expect(update.$set).toEqual({ commissions: [{ Commission: '9%' }] });
      expect(update.$set).not.toHaveProperty('merchant_domains');
    });

    // #5465 (the card's note on #4969): the GoGoCash fee mode is the admin's
    // choice, saved with the Cashback save (#5445). Get best rate saves the
    // partner's refresh, and a refresh never changes the mode.
    it('fetchBest > never lets a provider refresh change the GoGoCash fee mode', async () => {
      const provider = {
        source: 'involve',
        isEnabled: jest.fn().mockReturnValue(true),
        refreshOffer: jest.fn().mockResolvedValue({
          commissions: [{ Commission: '9%' }],
          fee_mode: 'auto',
        }),
      };
      registry.providerFor.mockReturnValue(provider);
      offerModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          offer_id: 1001,
          offer_name: 'Shop A',
          source: 'involve',
          fee_mode: 'manual',
          commissions: [{ Commission: '5%' }],
          currency: 'THB',
        }),
      });

      await seamService.fetchBest(
        {
          offerId: '507f1f77bcf86cd799439011',
          affiliateNetworkId: 'involve_asia',
        },
        HQ_ACCESS,
      );

      const [, update] = offerModel.updateOne.mock.calls[0];
      expect(update.$set).toEqual({ commissions: [{ Commission: '9%' }] });
      expect(update.$set).not.toHaveProperty('fee_mode');
    });

    it('fetchBest > given optimise (no provider registered yet) > then it falls through to the unsupported path and never persists', async () => {
      registry.providerFor.mockReturnValue(null);
      offerModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439012',
          offer_id: 2002,
          offer_name: 'Shop B',
          source: 'optimise',
          commissions: [{ Commission: '4%' }],
          currency: 'THB',
        }),
      });

      const result = await seamService.fetchBest(
        {
          offerId: '507f1f77bcf86cd799439012',
          affiliateNetworkId: 'optimise',
        },
        HQ_ACCESS,
      );

      expect(registry.providerFor).toHaveBeenCalledWith('optimise');
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      // Falls back to the stored offer's own 4% — nothing refreshed.
      expect(result.bestRatePercent).toBe(4);
      expect(result.affiliateNetworkId).toBe('optimise');
    });

    it('fetchBest > given a disabled provider > then it falls through to not-connected and never refreshes or persists', async () => {
      const provider = {
        source: 'involve',
        isEnabled: jest.fn().mockReturnValue(false),
        refreshOffer: jest.fn(),
      };
      registry.providerFor.mockReturnValue(provider);
      offerModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          offer_id: 1001,
          offer_name: 'Shop A',
          source: 'involve',
          commissions: [{ Commission: '6.5%' }],
          currency: 'THB',
        }),
      });

      const result = await seamService.fetchBest(
        {
          offerId: '507f1f77bcf86cd799439011',
          affiliateNetworkId: 'involve_asia',
        },
        HQ_ACCESS,
      );

      expect(provider.refreshOffer).not.toHaveBeenCalled();
      expect(offerModel.updateOne).not.toHaveBeenCalled();
      expect(result.bestRatePercent).toBe(6.5);
    });
  });
});
