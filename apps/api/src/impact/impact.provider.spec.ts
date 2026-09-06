import { BadRequestException } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Offer } from 'src/offer/schemas/offer.schema';
import { ImpactAffiliateProvider } from './impact.provider';

describe('ImpactAffiliateProvider', () => {
  let provider: ImpactAffiliateProvider;
  const mockOfferModel = {
    findOne: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ImpactAffiliateProvider,
        {
          provide: getModelToken(Offer.name),
          useValue: mockOfferModel,
        },
      ],
    }).compile();

    provider = module.get<ImpactAffiliateProvider>(ImpactAffiliateProvider);
  });

  it('source is "impact"', () => {
    expect(provider.source).toBe('impact');
  });

  it('isEnabled returns true when partner/account is active', () => {
    expect(provider.isEnabled()).toBe(true);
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
    it('throws BadRequestException if offer is missing from database', async () => {
      mockOfferModel.findOne.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue(null),
        }),
      });

      await expect(
        provider.mintTrackingLink({
          userId: 'usr_123',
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
        userId: 'user_abc',
        offerId: 50251,
        merchantId: 50251,
      });

      expect(result.deeplink).toContain('subId1=user_abc');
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
        userId: 'user_abc',
        offerId: 50251,
        merchantId: 50251,
        targetUrl: 'https://www.popai.pro/pricing',
      });

      expect(result.deeplink).toContain('subId1=user_abc');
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
        userId: 'user_abc',
        offerId: 50251,
        merchantId: 50251,
        targetUrl: 'https://www.popai.pro/pricing',
      });

      expect(result.deeplink).toContain('subId1=user_abc');
      expect(result.deeplink).not.toContain('u=');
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
