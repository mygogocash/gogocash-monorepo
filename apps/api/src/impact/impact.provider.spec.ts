import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { MongoImpactAdapter } from './impact.mongo.adapter';
import { ImpactPort } from './impact.port';
import {
  ImpactAffiliateProvider,
  isImpactActiveContractGateOpen,
  isImpactCredentialsPresent,
  isImpactEnabled,
} from './impact.provider';
import { ImpactService } from './impact.service';

const MEMBER = '64b7f0c2a1b2c3d4e5f60718';

describe('ImpactAffiliateProvider', () => {
  let provider: ImpactAffiliateProvider;
  const OLD_ENV = { ...process.env };
  const mockOfferModel = {
    findOne: jest.fn(),
    find: jest.fn(),
    updateOne: jest.fn(),
  };
  const mockDeeplinkModel = {
    updateOne: jest.fn().mockResolvedValue({}),
  };
  const mockImpactService = { getActiveContracts: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env = { ...OLD_ENV };
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
    delete process.env.IMPACT_CATALOGUE_REFRESH_ENABLED;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ImpactAffiliateProvider,
        {
          // The real adapter over the model stand-ins, so every assertion on a
          // model call still checks what the provider's port sends.
          provide: ImpactPort,
          useValue: new MongoImpactAdapter(
            mockOfferModel as never,
            mockDeeplinkModel as never,
          ),
        },
        {
          provide: ImpactService,
          useValue: mockImpactService,
        },
      ],
    }).compile();

    provider = module.get<ImpactAffiliateProvider>(ImpactAffiliateProvider);
  });

  afterEach(() => {
    process.env = { ...OLD_ENV };
  });

  it('source is "impact"', () => {
    expect(provider.source).toBe('impact');
  });

  describe('isImpactCredentialsPresent / gate / isEnabled', () => {
    it('requires Account SID and auth token', () => {
      delete process.env.IMPACT_ACCOUNT_SID;
      delete process.env.IMPACT_AUTH_TOKEN;
      expect(isImpactCredentialsPresent()).toBe(false);

      process.env.IMPACT_ACCOUNT_SID = 'IR123';
      process.env.IMPACT_AUTH_TOKEN = 'secret';
      expect(isImpactCredentialsPresent()).toBe(true);

      process.env.IMPACT_ACCOUNT_SID = '   ';
      expect(isImpactCredentialsPresent()).toBe(false);
    });

    it('Active-contract gate opens only on exact IMPACT_ACTIVE_CONTRACT_GATE=1', () => {
      delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;
      expect(isImpactActiveContractGateOpen()).toBe(false);

      process.env.IMPACT_ACTIVE_CONTRACT_GATE = 'true';
      expect(isImpactActiveContractGateOpen()).toBe(false);

      process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
      expect(isImpactActiveContractGateOpen()).toBe(true);
    });

    it('isEnabled requires credentials AND Active-contract gate', () => {
      process.env.IMPACT_ACCOUNT_SID = 'IR123';
      process.env.IMPACT_AUTH_TOKEN = 'secret';
      delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;
      expect(provider.isEnabled()).toBe(false);
      expect(isImpactEnabled()).toBe(false);

      process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
      expect(provider.isEnabled()).toBe(true);
      expect(isImpactEnabled()).toBe(true);
    });
  });

  describe('syncOffers', () => {
    it('gated closed > throws clear not-configured / no Active contract', async () => {
      delete process.env.IMPACT_ACCOUNT_SID;
      delete process.env.IMPACT_AUTH_TOKEN;
      delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;

      await expect(provider.syncOffers()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      await expect(provider.syncOffers()).rejects.toThrow(/not configured/i);
    });

    it('credentials without Active gate > throws Active-contract message', async () => {
      process.env.IMPACT_ACCOUNT_SID = 'IR123';
      process.env.IMPACT_AUTH_TOKEN = 'secret';
      delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;

      await expect(provider.syncOffers()).rejects.toThrow(
        /Active Impact contract/i,
      );
    });

    it('gate open > returns upserted 0 without inventing rates', async () => {
      process.env.IMPACT_ACCOUNT_SID = 'IR123';
      process.env.IMPACT_AUTH_TOKEN = 'secret';
      process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';

      await expect(provider.syncOffers()).resolves.toEqual({ upserted: 0 });
    });

    describe('the refresh-only catalogue sync (#3111 slice 3)', () => {
      const SWITCH = 'IMPACT_CATALOGUE_REFRESH_ENABLED';
      const storedRows = [
        { offer_id: 50251, commissions: [{ Commission: '35% - 45%' }] },
        { offer_id: 50253, commissions: [{ Commission: '10%' }] },
      ];
      const activeContract = (campaignId: string, rate: string) => ({
        Id: `C-${campaignId}`,
        CampaignId: campaignId,
        Status: 'ACTIVE',
        HasCampaignTerms: false,
        Terms: {
          Currency: 'USD',
          EventPayouts: [
            { EventTypeName: 'Online Sale', DefaultPayoutRate: rate },
          ],
        },
      });
      let findChain: {
        select: jest.Mock;
        limit: jest.Mock;
        lean: jest.Mock;
        exec: jest.Mock;
      };

      beforeEach(() => {
        findChain = {
          select: jest.fn().mockReturnThis(),
          limit: jest.fn().mockReturnThis(),
          lean: jest.fn().mockReturnThis(),
          exec: jest.fn().mockResolvedValue(storedRows),
        };
        mockOfferModel.find.mockReturnValue(findChain);
        mockOfferModel.updateOne.mockResolvedValue({
          matchedCount: 1,
          modifiedCount: 1,
        });
        mockImpactService.getActiveContracts.mockResolvedValue([
          activeContract('50251', '40.00'),
          activeContract('60000', '9'),
        ]);
      });

      let logSpy: jest.SpyInstance;
      const logged = (): string[] =>
        logSpy.mock.calls.map((call) => String(call[0]));

      beforeEach(() => {
        logSpy = jest
          .spyOn(Logger.prototype, 'log')
          .mockImplementation(() => undefined);
      });

      afterEach(() => {
        logSpy.mockRestore();
      });

      it('given the switch is off > then it reads nothing and writes nothing', async () => {
        delete process.env[SWITCH];
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 0 });
        expect(mockOfferModel.find).not.toHaveBeenCalled();
        expect(mockImpactService.getActiveContracts).not.toHaveBeenCalled();
        expect(mockOfferModel.updateOne).not.toHaveBeenCalled();
      });

      it('given dry-run > then it reads the stored programmes and the contracts, writes nothing, prints one undo line per planned change, and its summary counts no write', async () => {
        process.env[SWITCH] = 'dry-run';
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 0 });
        expect(mockOfferModel.find).toHaveBeenCalledWith({
          source: 'impact',
          sync_mode: { $ne: 'manual' },
        });
        expect(findChain.select).toHaveBeenCalledWith('offer_id commissions');
        expect(findChain.limit).toHaveBeenCalledWith(2001);
        expect(mockImpactService.getActiveContracts).toHaveBeenCalledTimes(1);
        expect(mockOfferModel.updateOne).not.toHaveBeenCalled();
        expect(
          logged().filter((line) =>
            line.startsWith('impact_catalogue_refresh_terms'),
          ),
        ).toEqual([
          'impact_catalogue_refresh_terms mode=dry-run offer_id=50251 from=["35% - 45%"] to=["40%"]',
        ]);
        expect(logged()).toContainEqual(
          expect.stringContaining(' written=0 save_failed=0 unmatched=0 '),
        );
      });

      it('given 1 > then it rewrites only the terms and stamps of the stored programme with a readable contract, never inserting and never moving updatedAt', async () => {
        process.env[SWITCH] = '1';
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 1 });
        expect(mockOfferModel.updateOne).toHaveBeenCalledTimes(1);
        expect(mockOfferModel.updateOne).toHaveBeenCalledWith(
          { source: 'impact', offer_id: 50251, sync_mode: { $ne: 'manual' } },
          {
            $set: {
              commissions: [{ Commission: '40%' }],
              partner_last_synced_at: expect.any(Date),
              partner_last_sync_state: 'succeeded',
              partner_last_sync_error: null,
            },
          },
          { timestamps: false },
        );
        expect(logged()).toContainEqual(
          expect.stringContaining(' written=1 save_failed=0 unmatched=0 '),
        );
      });

      it('given one write fails > then the others are still written, only the written count, and the summary counts the failed write', async () => {
        process.env[SWITCH] = '1';
        mockImpactService.getActiveContracts.mockResolvedValue([
          activeContract('50251', '40.00'),
          activeContract('50253', '12'),
        ]);
        mockOfferModel.updateOne
          .mockRejectedValueOnce(new Error('write conflict'))
          .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 1 });
        expect(mockOfferModel.updateOne).toHaveBeenCalledTimes(2);
        expect(logged()).toContainEqual(
          expect.stringContaining(' written=1 save_failed=1 unmatched=0 '),
        );
      });

      it('given a write finds its row but changes nothing > then it is counted neither as written nor as unmatched', async () => {
        process.env[SWITCH] = '1';
        mockOfferModel.updateOne.mockResolvedValue({
          matchedCount: 1,
          modifiedCount: 0,
        });
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 0 });
        expect(logged()).toContainEqual(
          expect.stringContaining(' written=0 save_failed=0 unmatched=0 '),
        );
        expect(
          logged().filter((line) =>
            line.startsWith('impact_catalogue_refresh_terms'),
          ),
        ).toEqual([]);
      });

      it('given more stored programmes than the bound > then it fails before asking Impact', async () => {
        process.env[SWITCH] = '1';
        findChain.exec.mockResolvedValue(
          Array.from({ length: 2001 }, (_, i) => ({ offer_id: i + 1 })),
        );
        await expect(provider.syncOffers()).rejects.toThrow(
          'IMPACT_CATALOGUE_TOO_MANY_PROGRAMMES',
        );
        expect(mockImpactService.getActiveContracts).not.toHaveBeenCalled();
        expect(mockOfferModel.updateOne).not.toHaveBeenCalled();
      });

      it('given the contracts read fails > then nothing is written', async () => {
        process.env[SWITCH] = '1';
        mockImpactService.getActiveContracts.mockRejectedValue(
          new Error('IMPACT_CONTRACTS_PAGE_CAP'),
        );
        await expect(provider.syncOffers()).rejects.toThrow(
          'IMPACT_CONTRACTS_PAGE_CAP',
        );
        expect(mockOfferModel.updateOne).not.toHaveBeenCalled();
      });

      it('given every rate reads under 1 > then it writes nothing, and the summary counts them as rate_under_one', async () => {
        process.env[SWITCH] = '1';
        mockImpactService.getActiveContracts.mockResolvedValue([
          activeContract('50251', '0.05'),
          activeContract('50253', '0.5'),
        ]);
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 0 });
        expect(mockOfferModel.updateOne).not.toHaveBeenCalled();
        expect(logged()).toContainEqual(
          expect.stringContaining(' rate_under_one=2 '),
        );
      });

      it('given no contract carries PayoutGroups > then the summary reports payout_groups_field_seen=0', async () => {
        process.env[SWITCH] = 'dry-run';
        await provider.syncOffers();
        expect(logged()).toContainEqual(
          expect.stringContaining(' payout_groups_field_seen=0 '),
        );
      });

      it('given a contract carries PayoutGroups, even an empty list > then the summary counts it', async () => {
        process.env[SWITCH] = 'dry-run';
        mockImpactService.getActiveContracts.mockResolvedValue([
          {
            ...activeContract('50251', '40.00'),
            Terms: {
              Currency: 'USD',
              EventPayouts: [
                {
                  EventTypeName: 'Online Sale',
                  DefaultPayoutRate: '40.00',
                  PayoutGroups: [],
                },
              ],
            },
          },
        ]);
        await provider.syncOffers();
        expect(logged()).toContainEqual(
          expect.stringContaining(' payout_groups_field_seen=1 '),
        );
      });

      it('given an update matches no row > then it is not counted as written, is counted as unmatched, and prints no undo line', async () => {
        process.env[SWITCH] = '1';
        mockImpactService.getActiveContracts.mockResolvedValue([
          activeContract('50251', '40.00'),
          activeContract('50253', '12'),
        ]);
        mockOfferModel.updateOne
          .mockResolvedValueOnce({ matchedCount: 0, modifiedCount: 0 })
          .mockResolvedValueOnce({ matchedCount: 1, modifiedCount: 1 });
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 1 });
        expect(mockOfferModel.updateOne).toHaveBeenCalledTimes(2);
        const undo = logged().filter((line) =>
          line.startsWith('impact_catalogue_refresh_terms'),
        );
        expect(undo).toHaveLength(1);
        expect(undo[0]).toContain('offer_id=50253');
        expect(logged()).toContainEqual(
          expect.stringContaining(' written=1 save_failed=0 unmatched=1 '),
        );
      });

      it('given more than 200 changes > then every modified row has its undo line', async () => {
        process.env[SWITCH] = '1';
        const rows = Array.from({ length: 205 }, (_, i) => ({
          offer_id: 1000 + i,
          commissions: [{ Commission: '35% - 45%' }],
        }));
        findChain.exec.mockResolvedValue(rows);
        mockImpactService.getActiveContracts.mockResolvedValue(
          rows.map((row) => activeContract(String(row.offer_id), '40.00')),
        );
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 205 });
        const undo = logged().filter((line) =>
          line.startsWith('impact_catalogue_refresh_terms'),
        );
        expect(undo).toHaveLength(205);
      });

      it('prints the old and new labels of a changed programme, and no undo line for an unchanged one', async () => {
        process.env[SWITCH] = '1';
        findChain.exec.mockResolvedValue([
          { offer_id: 50251, commissions: [{ Commission: '40%' }] },
          { offer_id: 50253, commissions: [{ Commission: '10%' }] },
        ]);
        mockImpactService.getActiveContracts.mockResolvedValue([
          activeContract('50251', '40.00'),
          activeContract('50253', '12'),
        ]);
        await expect(provider.syncOffers()).resolves.toEqual({ upserted: 2 });
        const undo = logged().filter((line) =>
          line.startsWith('impact_catalogue_refresh_terms'),
        );
        expect(undo).toEqual([
          'impact_catalogue_refresh_terms mode=apply offer_id=50253 from=["10%"] to=["12%"]',
        ]);
      });
    });
  });

  describe('isTrustedTrackingLink', () => {
    it('trusts standard Impact tracking domains', () => {
      expect(
        provider.isTrustedTrackingLink(
          'https://adguard.sjv.io/c/6999675/3815024/49891?subId1=u1',
          null,
        ),
      ).toBe(true);
      expect(
        provider.isTrustedTrackingLink(
          'https://brand.pxf.io/c/6999675/123/456',
          null,
        ),
      ).toBe(true);
      expect(
        provider.isTrustedTrackingLink('https://impact.com/click/123', null),
      ).toBe(true);
    });

    it('rejects untrusted third-party domains', () => {
      expect(
        provider.isTrustedTrackingLink('https://evil.com/phish', null),
      ).toBe(false);
    });
  });

  describe('mintTrackingLink', () => {
    it('throws ServiceUnavailableException when gated closed', async () => {
      delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;

      await expect(
        provider.mintTrackingLink({
          userId: 'u1',
          offerId: 1,
          merchantId: 1,
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
    });

    it('throws BadRequestException if offer is missing from database', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue(null),
        }),
      });

      await expect(
        provider.mintTrackingLink({
          userId: MEMBER,
          offerId: 99999,
          merchantId: 99999,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('mints tracking link with subId1 query param', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            offer_id: 50251,
            source: 'impact',
            tracking_link:
              'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
            allows_deep_linking: true,
          }),
        }),
      });

      const result = await provider.mintTrackingLink({
        userId: MEMBER,
        offerId: 50251,
        merchantId: 50251,
      });

      expect(result.deeplink).toContain(`subId1=${MEMBER}`);
      expect(result.deeplink).toContain('sheetspopaipro.sjv.io');
    });

    it('appends destination targetUrl via u param when allows_deep_linking is true', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            offer_id: 50251,
            source: 'impact',
            tracking_link:
              'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
            allows_deep_linking: true,
          }),
        }),
      });

      const result = await provider.mintTrackingLink({
        userId: MEMBER,
        offerId: 50251,
        merchantId: 50251,
        targetUrl: 'https://www.popai.pro/pricing',
      });

      expect(result.deeplink).toContain(`subId1=${MEMBER}`);
      expect(result.deeplink).toContain(
        'u=https%3A%2F%2Fwww.popai.pro%2Fpricing',
      );
    });

    it('does not append u param when allows_deep_linking is false', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            offer_id: 50251,
            source: 'impact',
            tracking_link:
              'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
            allows_deep_linking: false,
          }),
        }),
      });

      const result = await provider.mintTrackingLink({
        userId: MEMBER,
        offerId: 50251,
        merchantId: 50251,
        targetUrl: 'https://www.popai.pro/pricing',
      });

      expect(result.deeplink).toContain(`subId1=${MEMBER}`);
      expect(result.deeplink).not.toContain('u=');
    });

    it('#3111 > records the issued-link receipt the order re-read checks', async () => {
      const trackingLink =
        'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251';
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            offer_id: 50251,
            source: 'impact',
            tracking_link: trackingLink,
            allows_deep_linking: true,
          }),
        }),
      });

      const result = await provider.mintTrackingLink({
        userId: MEMBER,
        offerId: 50251,
        merchantId: 50251,
      });

      expect(mockDeeplinkModel.updateOne).toHaveBeenCalledTimes(1);
      expect(mockDeeplinkModel.updateOne).toHaveBeenCalledWith(
        {
          source: 'impact',
          user_id: new Types.ObjectId(MEMBER),
          offer_id: 50251,
          merchant_id: 50251,
          destination_hash: createHash('sha256')
            .update(trackingLink, 'utf8')
            .digest('hex'),
        },
        {
          $set: { deeplink: result.deeplink, destination_url: trackingLink },
          $push: { click_date: expect.any(Date) },
        },
        { upsert: true },
      );
    });

    it('#3111 > records the target page as the receipt destination when a target is deep-linked', async () => {
      const trackingLink =
        'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251';
      const targetUrl = 'https://www.popai.pro/pricing';
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            offer_id: 50251,
            source: 'impact',
            tracking_link: trackingLink,
            allows_deep_linking: true,
          }),
        }),
      });

      await provider.mintTrackingLink({
        userId: MEMBER,
        offerId: 50251,
        merchantId: 50251,
        targetUrl,
      });

      expect(mockDeeplinkModel.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({
          destination_hash: createHash('sha256')
            .update(targetUrl, 'utf8')
            .digest('hex'),
        }),
        expect.objectContaining({
          $set: expect.objectContaining({ destination_url: targetUrl }),
        }),
        { upsert: true },
      );
    });

    it('#3111 > refuses a member id that is not a user id', async () => {
      const error = await provider
        .mintTrackingLink({
          userId: 'user_abc',
          offerId: 50251,
          merchantId: 50251,
        })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect(
        (error as UnprocessableEntityException).getResponse(),
      ).toMatchObject({ code: 'AFFILIATE_MEMBER_TAG_UNAVAILABLE' });
      expect(mockOfferModel.findOne).not.toHaveBeenCalled();
      expect(mockDeeplinkModel.updateOne).not.toHaveBeenCalled();
    });

    it('#3111 > fails the mint when the receipt write fails', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            offer_id: 50251,
            source: 'impact',
            tracking_link:
              'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
            allows_deep_linking: true,
          }),
        }),
      });
      mockDeeplinkModel.updateOne.mockRejectedValueOnce(
        new Error('write failed'),
      );

      await expect(
        provider.mintTrackingLink({
          userId: MEMBER,
          offerId: 50251,
          merchantId: 50251,
        }),
      ).rejects.toThrow('write failed');
    });
  });

  describe('refreshOffer', () => {
    it('returns null if offer not found in database', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue(null),
        }),
      });

      const patch = await provider.refreshOffer({ offer_id: 999 });
      expect(patch).toBeNull();
    });

    it('returns tracking_link patch if offer had no tracking_link', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            offer_id: 50251,
            tracking_link:
              'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
          }),
        }),
      });

      const patch = await provider.refreshOffer({ offer_id: 50251 });
      expect(patch).toEqual({
        tracking_link: 'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
      });
    });
  });
});
