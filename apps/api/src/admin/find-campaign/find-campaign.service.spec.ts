import {
  ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
} from '@gogocash/contracts';
import { FindCampaignService } from './find-campaign.service';

type OfferRow = Record<string, unknown>;

function lean(rows: OfferRow[]) {
  return {
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      }),
    }),
  };
}

function makeService(rows: OfferRow[], findOfferByOfferId = jest.fn()) {
  const offerModel = {
    find: jest.fn().mockReturnValue(lean(rows)),
  };
  const service = new FindCampaignService(
    offerModel as never,
    { findOfferByOfferId } as never,
  );
  return { service, offerModel, findOfferByOfferId };
}

describe('FindCampaignService (#3890)', () => {
  describe('Involve', () => {
    const stored = {
      source: 'involve',
      offer_id: 4242,
      offer_name: 'Shopee TH - CPS',
      tracking_link: 'https://invl.me/aff_c?offer_id=4242',
      commissions: [{ Commission: '5%' }],
      countries: 'TH',
      validation_terms: 7,
      payment_terms: 45,
      partner_description:
        'Allowed methods: Cashback, Content sites.\nDisallowed methods: Brand bidding.',
    };

    it('matches the stored link when the paste carries extra tracking params', async () => {
      const { service, findOfferByOfferId } = makeService([stored]);
      await expect(
        service.find(
          'involve',
          'https://invl.me/aff_c?offer_id=4242&aff_sub=user_id:1',
        ),
      ).resolves.toEqual({
        status: 'found',
        name: 'Shopee TH - CPS',
        campaign_id: '4242',
        rate: '5%',
        countries: ['TH'],
        approved: true,
        tracking_days: 7,
        confirm_days: 45,
        cashback_rule: 'allowed',
        cashback_rule_note: null,
      });
      expect(findOfferByOfferId).not.toHaveBeenCalled();
    });

    it('does not match another campaign link', async () => {
      const { service } = makeService([stored]);
      await expect(
        service.find('involve', 'https://invl.me/aff_c?offer_id=9999'),
      ).resolves.toEqual({
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      });
    });
  });

  describe('AccessTrade', () => {
    const stored = {
      source: 'accesstrade',
      offer_id: 9001,
      offer_name: 'Lazada AT',
      tracking_link: 'https://atth.me/x?mcn=9001',
      commissions: [{ CPS: '3%' }],
    };

    it('matches with extra params and leaves days, countries and cashback empty', async () => {
      const { service } = makeService([stored]);
      await expect(
        service.find('accesstrade', 'https://atth.me/x?mcn=9001&uid=abc'),
      ).resolves.toEqual({
        status: 'found',
        name: 'Lazada AT',
        campaign_id: '9001',
        rate: '3%',
        countries: [],
        approved: true,
        tracking_days: null,
        confirm_days: null,
        cashback_rule: null,
        cashback_rule_note: null,
      });
    });

    it('does not match another campaign link', async () => {
      const { service } = makeService([stored]);
      await expect(
        service.find('accesstrade', 'https://atth.me/x?mcn=1111'),
      ).resolves.toEqual({
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      });
    });
  });

  describe('Optimise', () => {
    const stored = {
      source: 'optimise',
      offer_id: 1001,
      offer_name: 'Acme Store',
      tracking_link: 'https://omgt1.com/c/1001',
      commissions: [{ commission: '5' }],
      countries: 'Thailand',
      tracking_days: 30,
    };

    it('matches with extra params and fills cashback from one live findOfferByOfferId call', async () => {
      const findOfferByOfferId = jest.fn().mockResolvedValue({
        offer_id: 1001,
        cashback: true,
      });
      const { service } = makeService([stored], findOfferByOfferId);
      await expect(
        service.find('optimise', 'https://omgt1.com/c/1001?uid=1'),
      ).resolves.toEqual({
        status: 'found',
        name: 'Acme Store',
        campaign_id: '1001',
        rate: '5',
        countries: ['Thailand'],
        approved: null,
        tracking_days: 30,
        confirm_days: null,
        cashback_rule: 'allowed',
        cashback_rule_note: null,
      });
      expect(findOfferByOfferId).toHaveBeenCalledWith(1001);
    });

    it('does not match another campaign link', async () => {
      const { service, findOfferByOfferId } = makeService([stored]);
      await expect(
        service.find('optimise', 'https://omgt1.com/c/9999'),
      ).resolves.toEqual({
        status: 'not_found',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
      });
      expect(findOfferByOfferId).not.toHaveBeenCalled();
    });

    it('returns an empty cashback rule and says so when the live call fails', async () => {
      const findOfferByOfferId = jest
        .fn()
        .mockRejectedValue(new Error('upstream'));
      const { service } = makeService([stored], findOfferByOfferId);
      await expect(
        service.find('optimise', 'https://omgt1.com/c/1001'),
      ).resolves.toMatchObject({
        status: 'found',
        campaign_id: '1001',
        cashback_rule: null,
        cashback_rule_note: ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
      });
    });

    it('returns an empty cashback rule and says so when the live call returns null', async () => {
      const findOfferByOfferId = jest.fn().mockResolvedValue(null);
      const { service } = makeService([stored], findOfferByOfferId);
      await expect(
        service.find('optimise', 'https://omgt1.com/c/1001'),
      ).resolves.toMatchObject({
        status: 'found',
        cashback_rule: null,
        cashback_rule_note: ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
      });
    });
  });

  describe('Impact', () => {
    it('answers not_supported without reading offers', async () => {
      const { service, offerModel, findOfferByOfferId } = makeService([]);
      await expect(
        service.find('impact', 'https://sjv.io/c/1'),
      ).resolves.toEqual({
        status: 'not_supported',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
      });
      expect(offerModel.find).not.toHaveBeenCalled();
      expect(findOfferByOfferId).not.toHaveBeenCalled();
    });
  });
});
