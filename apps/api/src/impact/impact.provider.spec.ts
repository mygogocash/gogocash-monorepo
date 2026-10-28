import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import {
  ImpactAffiliateProvider,
  isImpactActiveContractGateOpen,
  isImpactCredentialsPresent,
  isImpactEnabled,
} from './impact.provider';

const MEMBER = '64b7f0c2a1b2c3d4e5f60718';

describe('ImpactAffiliateProvider', () => {
  let provider: ImpactAffiliateProvider;
  const OLD_ENV = { ...process.env };
  const mockOfferModel = {
    findOne: jest.fn(),
  };
  const mockDeeplinkModel = {
    updateOne: jest.fn().mockResolvedValue({}),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env = { ...OLD_ENV };
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ImpactAffiliateProvider,
        {
          provide: getModelToken(Offer.name),
          useValue: mockOfferModel,
        },
        {
          provide: getModelToken(Deeplink.name),
          useValue: mockDeeplinkModel,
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
