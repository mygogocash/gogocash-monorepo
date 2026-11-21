import {
  ADMIN_V2_FIND_CAMPAIGN_CASHBACK_UNAVAILABLE_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_FOUND_MESSAGE,
  ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
} from '@gogocash/contracts';
import { Types } from 'mongoose';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoFindCampaignAdapter } from './find-campaign.mongo.adapter';
import { FindCampaignService } from './find-campaign.service';

type OfferRow = Record<string, unknown>;
type BrandRow = Record<string, unknown> & { _id: unknown };

const HQ = HQ_ACCESS;

function countryTeam(...codes: string[]): AdminGeoAccess {
  return { scope: { kind: 'country', countryCodes: codes }, countrySet: codes };
}

function lean(rows: OfferRow[]) {
  return {
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      }),
    }),
  };
}

/**
 * `rows` answers the partner's synced rows; `manual` answers the query for
 * manual programs in a brand (#5486), told apart by `source: 'manual'`.
 */
function makeService(
  rows: OfferRow[],
  findOfferByOfferId = jest.fn(),
  options: { manual?: OfferRow[]; brands?: BrandRow[] } = {},
) {
  const offerModel = {
    find: jest.fn((filter: Record<string, unknown>) =>
      lean(filter.source === 'manual' ? (options.manual ?? []) : rows),
    ),
  };
  // Answers by id only, whatever the filter's other clauses: the service
  // decides from the fields it reads whether a brand was deleted.
  const brandModel = {
    findOne: jest.fn((filter: { _id: unknown }) => ({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockReturnValue({
          exec: jest
            .fn()
            .mockResolvedValue(
              (options.brands ?? []).find(
                (brand) => String(brand._id) === String(filter._id),
              ) ?? null,
            ),
        }),
      }),
    })),
  };
  const service = new FindCampaignService(
    new MongoFindCampaignAdapter(offerModel as never, brandModel as never),
    { findOfferByOfferId } as never,
  );
  return { service, offerModel, brandModel, findOfferByOfferId };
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
          HQ,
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
        service.find('involve', 'https://invl.me/aff_c?offer_id=9999', HQ),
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
        service.find('accesstrade', 'https://atth.me/x?mcn=9001&uid=abc', HQ),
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
        service.find('accesstrade', 'https://atth.me/x?mcn=1111', HQ),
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
        service.find('optimise', 'https://omgt1.com/c/1001?uid=1', HQ),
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
        service.find('optimise', 'https://omgt1.com/c/9999', HQ),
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
        service.find('optimise', 'https://omgt1.com/c/1001', HQ),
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
        service.find('optimise', 'https://omgt1.com/c/1001', HQ),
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
        service.find('impact', 'https://sjv.io/c/1', HQ),
      ).resolves.toEqual({
        status: 'not_supported',
        message: ADMIN_V2_FIND_CAMPAIGN_NOT_SUPPORTED_MESSAGE,
      });
      expect(offerModel.find).not.toHaveBeenCalled();
      expect(findOfferByOfferId).not.toHaveBeenCalled();
    });
  });

  describe('who already holds the link (#5486 slice A)', () => {
    const SHOPEE = new Types.ObjectId('665f0c0ffee00000000b1001');
    const PROGRAM = new Types.ObjectId('665f0c0ffee00000000b0001');
    const MANUAL = new Types.ObjectId('665f0c0ffee00000000b0099');
    const LINK = 'https://invl.me/aff_c?offer_id=5031';
    const brands = [{ _id: SHOPEE, brand_name: 'Shopee Official' }];
    const heldRow = {
      _id: PROGRAM,
      brand_id: SHOPEE,
      source: 'involve',
      offer_id: 5031,
      offer_name: 'Shopee TH - CPS',
      partner_display_name: 'Shopee - CPS',
      tracking_link: LINK,
      countries: 'Thailand',
      countries_iso: ['TH'],
    };
    const freeRow = {
      _id: new Types.ObjectId('665f0c0ffee00000000b0042'),
      source: 'involve',
      offer_id: 5031,
      offer_name: 'Shopee - CPS',
      tracking_link: LINK,
      countries: 'Thailand',
    };
    const manualRow = {
      _id: MANUAL,
      brand_id: SHOPEE,
      source: 'manual',
      offer_name: 'Shopee - manual',
      offer_name_display: 'Shopee',
      tracking_link: LINK,
      countries: 'TH',
      countries_iso: ['TH'],
    };

    it('names our program, its brand and its country when the matched synced row is in a brand', async () => {
      const { service } = makeService([heldRow], jest.fn(), { brands });
      const answer = await service.find('involve', `${LINK}&aff_sub=1`, HQ);
      expect(answer).toMatchObject({ status: 'found', campaign_id: '5031' });
      expect(answer).toHaveProperty('owner', {
        in_your_markets: true,
        program_id: String(PROGRAM),
        program_name: 'Shopee TH - CPS',
        brand: { id: String(SHOPEE), name: 'Shopee Official' },
        countries: ['TH'],
        is_worldwide: false,
      });
    });

    it('leaves owner out when no program in a brand carries the link', async () => {
      const elsewhere = {
        ...manualRow,
        tracking_link: 'https://invl.me/aff_c?offer_id=7777',
      };
      const { service, brandModel } = makeService([freeRow], jest.fn(), {
        manual: [elsewhere],
        brands,
      });
      const answer = await service.find('involve', LINK, HQ);
      expect(answer).toMatchObject({ status: 'found', campaign_id: '5031' });
      expect(answer).not.toHaveProperty('owner');
      expect(brandModel.findOne).not.toHaveBeenCalled();
    });

    it('names a manual program made from the pasted link, and keeps the partner campaign', async () => {
      const { service, offerModel } = makeService([freeRow], jest.fn(), {
        manual: [manualRow],
        brands,
      });
      const answer = await service.find('involve', LINK, HQ);
      expect(answer).toMatchObject({
        status: 'found',
        name: 'Shopee - CPS',
        campaign_id: '5031',
      });
      expect(answer).toHaveProperty('owner', {
        in_your_markets: true,
        program_id: String(MANUAL),
        program_name: 'Shopee - manual',
        brand: { id: String(SHOPEE), name: 'Shopee Official' },
        countries: ['TH'],
        is_worldwide: false,
      });
      // Only manual programs that belong to a brand are read.
      expect(offerModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'manual',
          brand_id: { $ne: null },
        }),
      );
    });

    it('prefers the matching row already in a brand when several stored rows match', async () => {
      // A stored link with no params matches every paste on its path.
      const loose = {
        ...freeRow,
        offer_id: 1,
        tracking_link: 'https://invl.me/aff_c',
      };
      const { service } = makeService([loose, heldRow], jest.fn(), {
        brands,
      });
      const answer = await service.find('involve', LINK, HQ);
      expect(answer).toMatchObject({ status: 'found', campaign_id: '5031' });
      expect(answer).toHaveProperty('owner.program_id', String(PROGRAM));
    });

    it('says the link is taken, naming no program or brand, when the holder is outside the admin markets', async () => {
      const { service, brandModel } = makeService([heldRow], jest.fn(), {
        brands,
      });
      const answer = await service.find('involve', LINK, countryTeam('SG'));
      expect(answer).toMatchObject({ status: 'found', campaign_id: '5031' });
      expect(answer).toHaveProperty('owner', { in_your_markets: false });
      const text = JSON.stringify(answer);
      expect(text).not.toContain(String(PROGRAM));
      expect(text).not.toContain(String(SHOPEE));
      expect(text).not.toContain('Shopee TH - CPS');
      expect(text).not.toContain('Shopee Official');
      expect(brandModel.findOne).not.toHaveBeenCalled();
    });

    it('applies the same market rule to a manual holder', async () => {
      const { service } = makeService([freeRow], jest.fn(), {
        manual: [manualRow],
        brands,
      });
      await expect(
        service.find('involve', LINK, countryTeam('SG')),
      ).resolves.toHaveProperty('owner', { in_your_markets: false });
    });

    it('names the holder to a country team whose markets include it', async () => {
      const { service } = makeService([heldRow], jest.fn(), { brands });
      await expect(
        service.find('involve', LINK, countryTeam('TH')),
      ).resolves.toHaveProperty('owner.program_id', String(PROGRAM));
    });

    it('keeps a holder with no stored country from a country team (fail closed), and names it to HQ', async () => {
      const unplaced = { ...heldRow, countries: '', countries_iso: [] };
      const { service } = makeService([unplaced], jest.fn(), { brands });
      await expect(
        service.find('involve', LINK, countryTeam('TH')),
      ).resolves.toHaveProperty('owner', { in_your_markets: false });
      await expect(service.find('involve', LINK, HQ)).resolves.toHaveProperty(
        'owner',
        expect.objectContaining({
          in_your_markets: true,
          countries: [],
          is_worldwide: false,
        }),
      );
    });

    it('marks a worldwide holder, which every country team sees', async () => {
      const worldwide = {
        ...heldRow,
        countries: 'GLOBAL',
        countries_iso: ['GLOBAL'],
      };
      const { service } = makeService([worldwide], jest.fn(), { brands });
      await expect(
        service.find('involve', LINK, countryTeam('TH')),
      ).resolves.toHaveProperty(
        'owner',
        expect.objectContaining({
          in_your_markets: true,
          countries: [],
          is_worldwide: true,
        }),
      );
    });

    it('still says the link is taken when the brand record is gone, with brand null', async () => {
      const { service } = makeService([heldRow], jest.fn(), { brands: [] });
      await expect(service.find('involve', LINK, HQ)).resolves.toHaveProperty(
        'owner',
        expect.objectContaining({ program_id: String(PROGRAM), brand: null }),
      );
    });

    it('names no brand for a deleted brand (switched off with no switch-off record), and the link stays taken', async () => {
      const deleted = {
        _id: SHOPEE,
        brand_name: 'Shopee Official',
        disabled: true,
      };
      const { service, brandModel } = makeService([heldRow], jest.fn(), {
        brands: [deleted],
      });
      await expect(service.find('involve', LINK, HQ)).resolves.toHaveProperty(
        'owner',
        expect.objectContaining({
          in_your_markets: true,
          program_id: String(PROGRAM),
          brand: null,
        }),
      );
      const select = (
        brandModel.findOne.mock.results[0]!.value as { select: jest.Mock }
      ).select;
      expect(String(select.mock.calls[0]![0]).split(/\s+/)).toEqual(
        expect.arrayContaining(['brand_name', 'disabled', 'switched_off']),
      );
    });

    it('still names a brand that is only switched off, which can be switched on again', async () => {
      const switchedOff = {
        _id: SHOPEE,
        brand_name: 'Shopee Official',
        disabled: true,
        switched_off: { reason: 'Paused', at: new Date('2026-11-01') },
      };
      const { service } = makeService([heldRow], jest.fn(), {
        brands: [switchedOff],
      });
      await expect(service.find('involve', LINK, HQ)).resolves.toHaveProperty(
        'owner.brand',
        { id: String(SHOPEE), name: 'Shopee Official' },
      );
    });

    it('prefers a holder in the admin markets over one outside them', async () => {
      const sgHolder = {
        ...heldRow,
        _id: new Types.ObjectId('665f0c0ffee00000000b0001'),
        offer_name: 'Shopee SG - CPS',
        countries: 'Singapore',
        countries_iso: ['SG'],
      };
      const thHolder = {
        ...heldRow,
        _id: new Types.ObjectId('665f0c0ffee00000000b0002'),
        offer_name: 'Shopee TH - CPS',
        countries: 'Thailand',
        countries_iso: ['TH'],
      };
      const { service } = makeService([sgHolder, thHolder], jest.fn(), {
        brands,
      });
      const answer = await service.find('involve', LINK, countryTeam('TH'));
      expect(answer).toHaveProperty('owner', {
        in_your_markets: true,
        program_id: String(thHolder._id),
        program_name: 'Shopee TH - CPS',
        brand: { id: String(SHOPEE), name: 'Shopee Official' },
        countries: ['TH'],
        is_worldwide: false,
      });
      expect(JSON.stringify(answer)).not.toContain('Shopee SG - CPS');
    });

    it('prefers a manual holder in the admin markets over a synced holder outside them', async () => {
      const sgHolder = {
        ...heldRow,
        countries: 'Singapore',
        countries_iso: ['SG'],
      };
      const { service } = makeService([sgHolder], jest.fn(), {
        manual: [manualRow],
        brands,
      });
      await expect(
        service.find('involve', LINK, countryTeam('TH')),
      ).resolves.toHaveProperty('owner.program_id', String(MANUAL));
    });

    it('picks among several holders by id, whatever order the database returns them in', async () => {
      const first = {
        ...heldRow,
        _id: new Types.ObjectId('665f0c0ffee00000000b0001'),
      };
      const second = {
        ...heldRow,
        _id: new Types.ObjectId('665f0c0ffee00000000b0002'),
      };
      for (const order of [
        [first, second],
        [second, first],
      ]) {
        const { service } = makeService(order, jest.fn(), { brands });
        await expect(service.find('involve', LINK, HQ)).resolves.toHaveProperty(
          'owner.program_id',
          String(first._id),
        );
      }
    });

    it('reads only manual programs on the pasted host, by an anchored pattern', async () => {
      const { service, offerModel } = makeService([freeRow], jest.fn(), {
        manual: [manualRow],
        brands,
      });
      await service.find('involve', LINK, HQ);
      const manualCall = offerModel.find.mock.calls.find(
        ([filter]) => (filter as { source?: unknown }).source === 'manual',
      );
      expect(manualCall).toBeDefined();
      const trackingLink = (
        manualCall![0] as {
          tracking_link: { $regex: RegExp };
        }
      ).tracking_link;
      expect(trackingLink.$regex).toBeInstanceOf(RegExp);
      expect(trackingLink.$regex.test(LINK)).toBe(true);
      expect(trackingLink.$regex.test('https://WWW.INVL.ME/aff_c')).toBe(true);
      expect(trackingLink.$regex.test('https://omgt1.com/c/1')).toBe(false);
      expect(trackingLink.$regex.test('https://invl.me.evil.com/x')).toBe(
        false,
      );
    });
  });

  /**
   * Review of #5486 slice A: attach writes our brand's data over a synced
   * row (`brand.service.ts` attach: `offer_name` and `offer_name_display` =
   * the brand name, `categories` = the brand's, `countries` = the attach
   * countries, `description` = the brand's), `max_cap` is our cap and
   * `tracking_days` our period. Outside the admin's markets none of it may
   * leave in the campaign fields either.
   */
  describe('campaign fields when the holder is outside the admin markets (#5486 review)', () => {
    const SHOPEE = new Types.ObjectId('665f0c0ffee00000000b1001');
    const PROGRAM = new Types.ObjectId('665f0c0ffee00000000b0001');
    const LINK = 'https://invl.me/aff_c?offer_id=5031';
    const brands = [{ _id: SHOPEE, brand_name: 'Shopee Official' }];
    // Shaped like a pre-August-2026 synced row after a real attach: no
    // partner_display_name or partner_description.
    const attached = {
      _id: PROGRAM,
      brand_id: SHOPEE,
      source: 'involve',
      offer_id: 5031,
      offer_name: 'Shopee Official',
      offer_name_display: 'Shopee Official',
      description: 'Shopee Official store. Allowed methods: Cashback.',
      categories: 'Marketplace, Fashion',
      countries: 'Thailand',
      countries_iso: ['TH'],
      max_cap: 400,
      tracking_days: 30,
      confirm_days: 60,
      validation_terms: 7,
      payment_terms: 45,
      commissions: [{ Commission: '5%' }],
      commission_tracking: 'CPS',
      currency: 'THB',
      tracking_link: LINK,
    };

    it('presents only what the partner gave: no brand name, countries, category, cap, period or brand terms', async () => {
      const { service } = makeService([attached], jest.fn(), { brands });
      const answer = await service.find('involve', LINK, countryTeam('SG'));
      expect(answer).toEqual({
        status: 'found',
        name: '',
        campaign_id: '5031',
        rate: '5%',
        countries: [],
        approved: true,
        tracking_days: 7,
        confirm_days: 45,
        cashback_rule: null,
        cashback_rule_note: null,
        tracking_model: 'CPS',
        currency: 'THB',
        owner: { in_your_markets: false },
      });
      const text = JSON.stringify(answer);
      for (const ours of [
        'Shopee Official',
        'Marketplace',
        'Fashion',
        'Thailand',
        String(PROGRAM),
        String(SHOPEE),
      ]) {
        expect(text).not.toContain(ours);
      }
      expect(answer).not.toHaveProperty('max_cap');
      expect(answer).not.toHaveProperty('category');
    });

    it("names the campaign by the partner's own name when the row keeps it", async () => {
      const { service } = makeService(
        [{ ...attached, partner_display_name: 'Shopee - CPS' }],
        jest.fn(),
        { brands },
      );
      await expect(
        service.find('involve', LINK, countryTeam('SG')),
      ).resolves.toMatchObject({ name: 'Shopee - CPS', countries: [] });
    });

    it('builds the campaign from a matching row no brand holds, when there is one', async () => {
      const free = {
        _id: new Types.ObjectId('665f0c0ffee00000000b0042'),
        source: 'involve',
        offer_id: 5031,
        offer_name: 'Shopee - CPS',
        partner_display_name: 'Shopee - CPS',
        countries: 'Thailand, Singapore',
        commissions: [{ Commission: '6%' }],
        tracking_link: LINK,
      };
      const { service } = makeService([attached, free], jest.fn(), {
        brands,
      });
      const answer = await service.find('involve', LINK, countryTeam('SG'));
      expect(answer).toMatchObject({
        status: 'found',
        name: 'Shopee - CPS',
        rate: '6%',
        countries: ['Thailand', 'Singapore'],
        owner: { in_your_markets: false },
      });
      const text = JSON.stringify(answer);
      expect(text).not.toContain('Shopee Official');
      expect(text).not.toContain('Fashion');
      expect(answer).not.toHaveProperty('max_cap');
    });

    it('keeps the full campaign for an admin whose markets include the holder', async () => {
      const { service } = makeService([attached], jest.fn(), { brands });
      await expect(
        service.find('involve', LINK, countryTeam('TH')),
      ).resolves.toMatchObject({
        name: 'Shopee Official',
        countries: ['Thailand'],
        category: 'Marketplace, Fashion',
        max_cap: 400,
        owner: { in_your_markets: true, program_id: String(PROGRAM) },
      });
    });
  });

  describe("the partner's tracking model, max cap, currency and category (#5486 slice A)", () => {
    const LINK = 'https://invl.me/aff_c?offer_id=4242';
    const base = {
      source: 'involve',
      offer_id: 4242,
      offer_name: 'Shopee TH - CPS',
      tracking_link: LINK,
    };
    const PARTNER_KEYS = ['tracking_model', 'max_cap', 'currency', 'category'];

    it('returns each one the synced row holds', async () => {
      const { service } = makeService([
        {
          ...base,
          commission_tracking: ' CPS ',
          max_cap: 250,
          currency: 'THB',
          categories: 'Marketplace',
        },
      ]);
      await expect(service.find('involve', LINK, HQ)).resolves.toMatchObject({
        status: 'found',
        tracking_model: 'CPS',
        max_cap: 250,
        currency: 'THB',
        category: 'Marketplace',
      });
    });

    it('returns them on the Optimise answer too', async () => {
      const findOfferByOfferId = jest
        .fn()
        .mockResolvedValue({ offer_id: 1001, cashback: true });
      const { service } = makeService(
        [
          {
            source: 'optimise',
            offer_id: 1001,
            offer_name: 'Acme Store',
            tracking_link: 'https://omgt1.com/c/1001',
            commission_tracking: 'percentage',
            currency: 'GBP',
          },
        ],
        findOfferByOfferId,
      );
      const answer = await service.find(
        'optimise',
        'https://omgt1.com/c/1001',
        HQ,
      );
      expect(answer).toMatchObject({
        tracking_model: 'percentage',
        currency: 'GBP',
        cashback_rule: 'allowed',
      });
      expect(answer).not.toHaveProperty('max_cap');
      expect(answer).not.toHaveProperty('category');
    });

    it.each([
      ['missing', {}],
      [
        'empty or blank',
        {
          commission_tracking: '',
          max_cap: null,
          currency: '  ',
          categories: '',
        },
      ],
      [
        'zero cap',
        {
          commission_tracking: '   ',
          max_cap: 0,
          currency: null,
          categories: '   ',
        },
      ],
      ['negative cap', { max_cap: -5 }],
      ['cap stored as text', { max_cap: '250' }],
      ['cap not a number', { max_cap: Number.NaN }],
      ['cap infinite', { max_cap: Number.POSITIVE_INFINITY }],
      [
        'values that are not text',
        { commission_tracking: 5, currency: 764, categories: ['Marketplace'] },
      ],
    ])(
      'leaves out each one the partner did not give (%s), never 0, "" or a default currency',
      async (_label, fields) => {
        const { service } = makeService([{ ...base, ...fields }]);
        const answer = await service.find('involve', LINK, HQ);
        expect(answer).toMatchObject({ status: 'found', campaign_id: '4242' });
        for (const key of PARTNER_KEYS) {
          expect(answer).not.toHaveProperty(key);
        }
      },
    );

    it('reads the fields it needs from the synced row', async () => {
      const { service, offerModel } = makeService([base]);
      await service.find('involve', LINK, HQ);
      const select = (
        offerModel.find.mock.results[0]!.value as { select: jest.Mock }
      ).select;
      const projected = String(select.mock.calls[0]![0]).split(/\s+/);
      expect(projected).toEqual(
        expect.arrayContaining([
          'commission_tracking',
          'max_cap',
          'currency',
          'categories',
          'brand_id',
          'countries_iso',
          'is_global',
          'offer_name_display',
        ]),
      );
    });
  });
});
