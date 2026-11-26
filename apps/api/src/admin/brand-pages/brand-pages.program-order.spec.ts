import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import { BrandPagesService } from './brand-pages.service';

/**
 * #4537: each country's program order (Primary, 2nd, 3rd …), its save
 * (`PUT /admin/brand-pages/:brand/:country/order`), and the fallback to the
 * next live program in the order.
 */

function lean<T>(value: T) {
  return {
    lean: jest.fn().mockResolvedValue(value),
    select: jest.fn().mockReturnThis(),
  };
}

const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();
const CPS = new Types.ObjectId();
const APP = new Types.ObjectId();
const KOL = new Types.ObjectId();
const NEW = new Types.ObjectId();
const SG_CPS = new Types.ObjectId();
const LAZ_INV = new Types.ObjectId();
const LAZ_AT = new Types.ObjectId();

const TH = { countries_iso: ['TH'] };
const TERMS = { validation_terms: 60, payment_terms: 45 };
const ANSWERED = { cashback_allowed: true };

type Row = Record<string, unknown> & { _id: Types.ObjectId };

const SHOPEE_OFFERS: Row[] = [
  {
    _id: CPS,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH - CPS',
    source: 'involve',
    commission_store: 15,
    ...ANSWERED,
    ...TH,
    ...TERMS,
  },
  {
    _id: APP,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH - App',
    source: 'involve',
    commission_store: 3.5,
    ...ANSWERED,
    ...TH,
    ...TERMS,
  },
  {
    _id: KOL,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH - KOL',
    source: 'involve',
    commission_store: 12.69,
    disabled: true,
    ...ANSWERED,
    ...TH,
    ...TERMS,
  },
  {
    _id: NEW,
    brand_id: SHOPEE,
    offer_name: 'Shopee TH NEW',
    source: 'involve',
    commission_store: 5.49,
    partner_availability: 'unavailable',
    ...ANSWERED,
    ...TH,
    ...TERMS,
  },
  {
    _id: SG_CPS,
    brand_id: SHOPEE,
    offer_name: 'Shopee SG - CPS',
    source: 'involve',
    commission_store: 3.2,
    countries_iso: ['SG'],
    ...ANSWERED,
  },
];

const LAZADA_OFFERS: Row[] = [
  {
    _id: LAZ_INV,
    brand_id: LAZADA,
    offer_name: 'Lazada TH - CPS',
    source: 'involve',
    commission_store: 8.5,
    ...ANSWERED,
    ...TH,
  },
  {
    _id: LAZ_AT,
    brand_id: LAZADA,
    offer_name: 'Lazada TH - App',
    source: 'accesstrade',
    commission_store: 6,
    ...ANSWERED,
    ...TH,
  },
];

const ACTOR = { id: 'admin-1', label: 'nok.s' };
const SG_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countries: ['SG'] } as never,
  countrySet: ['SG'],
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countries: ['TH'] } as never,
  countrySet: ['TH'],
};

describe('BrandPagesService program order (#4537)', () => {
  let offers: Row[];
  let brands: Array<Record<string, unknown>>;
  let offerModel: { find: jest.Mock; updateMany: jest.Mock };
  let brandModel: {
    find: jest.Mock;
    findById: jest.Mock;
    findOne: jest.Mock;
    updateOne: jest.Mock;
  };
  let activity: { append: jest.Mock };
  let adminService: { updateOffer: jest.Mock };
  let service: BrandPagesService;

  beforeEach(() => {
    offers = [...SHOPEE_OFFERS, ...LAZADA_OFFERS].map((o) => ({ ...o }));
    brands = [
      {
        _id: SHOPEE,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        main_links: [{ country: 'TH', offer_id: CPS, set_by: 'ploy.k' }],
      },
      { _id: LAZADA, brand_name: 'Lazada', brand_slug: 'lazada' },
    ];
    offerModel = {
      find: jest.fn((filter: { brand_id?: Types.ObjectId }) =>
        lean(
          filter?.brand_id
            ? offers.filter(
                (o) => String(o.brand_id) === String(filter.brand_id),
              )
            : offers,
        ),
      ),
      updateMany: jest.fn(),
    };
    brandModel = {
      find: jest.fn(() => lean(brands)),
      findById: jest.fn((id: unknown) =>
        lean(brands.find((b) => String(b._id) === String(id)) ?? null),
      ),
      findOne: jest.fn(() => lean(null)),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    activity = { append: jest.fn().mockResolvedValue(undefined) };
    adminService = { updateOffer: jest.fn().mockResolvedValue({}) };
    service = new BrandPagesService(
      new MongoBrandPagesAdapter(
        offerModel as never,
        brandModel as never,
        { find: jest.fn(() => lean([])) } as never,
        {
          findOne: jest.fn(() => ({
            lean: () => ({ exec: jest.fn().mockResolvedValue({ system: 30 }) }),
          })),
        } as never,
      ),
      adminService as never,
      activity as never,
      {
        withNormalWrite: jest.fn(({ legacy }) => legacy()),
        // These cases never save Brand info, the one write in a transaction.
        withIntegrityMutationWithTx: jest.fn(),
      } as never,
    );
  });

  const patchOffer = (id: Types.ObjectId, patch: Record<string, unknown>) => {
    const row = offers.find((o) => String(o._id) === String(id))!;
    Object.assign(row, patch);
  };
  const saveOrder = (
    brandId: Types.ObjectId,
    country: string,
    ids: Types.ObjectId[],
  ) => {
    const brand = brands.find((b) => String(b._id) === String(brandId))!;
    brand.program_orders = [
      {
        country,
        offer_ids: ids,
        set_by: 'nok.s',
        set_at: new Date('2026-10-10T08:02:00.000Z'),
      },
    ];
  };
  const places = (page: { programmes: Array<Record<string, unknown>> }) =>
    page.programmes.map((p) => [p.name, p.place, p.is_main]);

  /** The one brand write a save makes: what it sets on the brand. */
  const brandWrite = () => {
    expect(brandModel.updateOne).toHaveBeenCalledTimes(1);
    const [filter, pipeline, options] = brandModel.updateOne.mock.calls[0];
    const set = pipeline[0].$set as Record<string, any>;
    const added = (field: string) =>
      set[field]
        ? (set[field].$concatArrays[1].$literal as Array<
            Record<string, unknown>
          >)
        : undefined;
    const cleared = (field: string) =>
      set[field]
        ? (set[field].$concatArrays[0].$filter.cond.$not[0].$in[1] as string[])
        : undefined;
    return {
      filter,
      options,
      mainLinks: added('main_links'),
      mainLinksCleared: cleared('main_links'),
      orders: added('program_orders'),
      ordersCleared: cleared('program_orders'),
    };
  };

  describe('the page read', () => {
    it('given a country with no saved order > then each program has its place in today’s list order, the main link Primary', async () => {
      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(places(page)).toEqual([
        ['Shopee TH - CPS', 0, true],
        ['Shopee TH - App', 1, false],
        ['Shopee TH - KOL', 2, false],
        ['Shopee TH NEW', 3, false],
      ]);
      expect(page.program_order).toEqual({
        country: 'TH',
        saved: false,
        primary_offer_id: String(CPS),
        set_by: null,
        set_at: null,
      });
    });

    it('given a saved order > then the programs come in it, and a program that joined since is last', async () => {
      saveOrder(SHOPEE, 'TH', [APP, CPS, KOL]);

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(places(page)).toEqual([
        ['Shopee TH - App', 0, true],
        ['Shopee TH - CPS', 1, false],
        ['Shopee TH - KOL', 2, false],
        ['Shopee TH NEW', 3, false],
      ]);
      expect(page.program_order).toEqual({
        country: 'TH',
        saved: true,
        primary_offer_id: String(APP),
        set_by: 'nok.s',
        set_at: '2026-10-10T08:02:00.000Z',
      });
      expect(page.main_link?.offer_id).toBe(String(APP));
      expect(page.customer_rate).toBe(3.5);
    });

    it('given the Primary paused by the partner > then the next live program in the order is the one customers get, and the Primary keeps its place', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP, KOL, NEW]);
      patchOffer(CPS, { partner_availability: 'unavailable' });

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(places(page)).toEqual([
        ['Shopee TH - CPS', 0, false],
        ['Shopee TH - App', 1, true],
        ['Shopee TH - KOL', 2, false],
        ['Shopee TH NEW', 3, false],
      ]);
      expect(page.program_order?.primary_offer_id).toBe(String(CPS));
      expect(page.main_link?.offer_id).toBe(String(APP));
      expect(page.customer_rate).toBe(3.5);
      expect(page.countries_without_main).toEqual([]);
      // The Primary stays the Primary; the 2nd is only in use (#4537 review).
      expect(
        page.programmes
          .slice(0, 2)
          .map((p) => [p.name, p.primary_in, p.main_in]),
      ).toEqual([
        ['Shopee TH - CPS', ['TH'], []],
        ['Shopee TH - App', [], ['TH']],
      ]);
    });

    it('given the Primary’s taps failing > then the next live program takes over', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP]);
      patchOffer(CPS, { consecutive_mint_failures: 10 });

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.main_link?.offer_id).toBe(String(APP));
      expect(page.programmes[0]).toMatchObject({
        offer_id: String(CPS),
        place: 0,
        taps_failing: true,
      });
    });

    it('given the next live program without a "Partner allows cashback" answer > then it is skipped for the one after it', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP, KOL]);
      patchOffer(CPS, { disabled: true });
      patchOffer(APP, { cashback_allowed: null });
      patchOffer(KOL, { disabled: false });

      const page = await service.get(String(SHOPEE), 'TH', HQ_ACCESS);

      expect(page.main_link?.offer_id).toBe(String(KOL));
    });

    it('given the next live program on another partner > then it still takes over, because the admin chose the order', async () => {
      saveOrder(LAZADA, 'TH', [LAZ_INV, LAZ_AT]);
      patchOffer(LAZ_INV, { disabled: true });

      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.main_link?.offer_id).toBe(String(LAZ_AT));
    });

    it('given two partners, no saved order and no main link > then the system still picks nothing (#3883)', async () => {
      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.main_link).toBeNull();
      expect(page.countries_without_main).toEqual(['TH']);
      expect(page.program_order).toMatchObject({
        saved: false,
        primary_offer_id: null,
      });
      expect(page.programmes.every((p) => !p.is_main)).toBe(true);
    });

    it('given a saved order where no program can serve but two are live > then the country is not listed as having no Primary (#4537 review)', async () => {
      saveOrder(LAZADA, 'TH', [LAZ_INV, LAZ_AT]);
      patchOffer(LAZ_INV, { consecutive_mint_failures: 10 });
      patchOffer(LAZ_AT, { consecutive_mint_failures: 10 });

      const page = await service.get(String(LAZADA), 'TH', HQ_ACCESS);

      expect(page.main_link).toBeNull();
      expect(page.program_order).toMatchObject({
        saved: true,
        primary_offer_id: String(LAZ_INV),
      });
      expect(page.countries_without_main).toEqual([]);
    });

    it('given the All tab > then programs have no place, since an order is per country', async () => {
      const page = await service.get(String(SHOPEE), 'ALL', HQ_ACCESS);

      expect(page.program_order).toBeNull();
      expect(page.programmes.every((p) => p.place === null)).toBe(true);
    });

    it('given the Brands list > then its main link follows the saved order too', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP]);
      patchOffer(CPS, { partner_availability: 'unavailable' });

      const list = await service.list({ country: 'TH' }, HQ_ACCESS);

      expect(list.data.find((r) => r.name === 'Shopee')?.main_link).toEqual({
        offer_id: String(APP),
        name: 'Shopee TH - App',
      });
    });
  });

  describe('setOrder', () => {
    it('given a live program moved to Primary > then the order and the main link are saved in one write, and the history says it in the drawing’s words', async () => {
      const page = await service.setOrder(
        String(SHOPEE),
        'TH',
        String(APP),
        0,
        HQ_ACCESS,
        ACTOR,
      );

      const write = brandWrite();
      expect(write.filter).toEqual({ _id: SHOPEE });
      expect(write.options).toEqual({ updatePipeline: true });
      expect(write.mainLinksCleared).toEqual(['TH']);
      expect(write.mainLinks).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_id: APP,
          set_by: 'nok.s',
        }),
      ]);
      expect(write.ordersCleared).toEqual(['TH']);
      expect(write.orders).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_ids: [APP, CPS, KOL, NEW],
          set_by: 'nok.s',
          // The program members get after the save, so a later takeover is
          // told apart from this admin move (program-takeover.ts).
          in_use_offer_id: APP,
        }),
      ]);
      expect(activity.append).toHaveBeenCalledTimes(1);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'admin-1',
          action: 'brand.program_order.set',
          entity_type: 'brand',
          entity_id: String(SHOPEE),
          summary:
            'Made Shopee TH - App primary in Thailand (was Shopee TH - CPS)',
          metadata: expect.objectContaining({
            country: 'TH',
            offer_id: String(APP),
            place: 0,
            previous_place: 1,
            previous_primary_offer_id: String(CPS),
            order: [String(APP), String(CPS), String(KOL), String(NEW)],
          }),
        }),
      );
      expect(page.view).toBe('TH');
    });

    it('given a move to another place > then only the order is saved, the others shift by one, and the history says the old place', async () => {
      await service.setOrder(
        String(SHOPEE),
        'TH',
        String(NEW),
        1,
        HQ_ACCESS,
        ACTOR,
      );

      const write = brandWrite();
      expect(write.mainLinks).toBeUndefined();
      expect(write.orders?.[0].offer_ids).toEqual([CPS, NEW, APP, KOL]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: 'Moved Shopee TH NEW to 2nd in Thailand (was 4th)',
        }),
      );
      expect(adminService.updateOffer).not.toHaveBeenCalled();
    });

    it('given the Primary moved down > then the program now first becomes the Primary, with the main-link checks', async () => {
      await service.setOrder(
        String(SHOPEE),
        'TH',
        String(CPS),
        2,
        HQ_ACCESS,
        ACTOR,
      );

      const write = brandWrite();
      expect(write.orders?.[0].offer_ids).toEqual([APP, KOL, CPS, NEW]);
      expect(write.mainLinks).toEqual([
        expect.objectContaining({ country: 'TH', offer_id: APP }),
      ]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          summary:
            'Moved Shopee TH - CPS to 3rd in Thailand (was Primary), so Shopee TH - App is primary',
        }),
      );
    });

    it('given a program that is not live moved to Primary > then it is refused and nothing is saved', async () => {
      const attempt = service.setOrder(
        String(SHOPEE),
        'TH',
        String(NEW),
        0,
        HQ_ACCESS,
        ACTOR,
      );

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(
        'Only a live programme can be the Primary. Switch it on first.',
      );
      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a program the partner does not allow cashback on moved to Primary > then it is refused with that reason', async () => {
      patchOffer(KOL, { disabled: false, cashback_allowed: false });

      await expect(
        service.setOrder(
          String(SHOPEE),
          'TH',
          String(KOL),
          0,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(/partner does not allow cashback/);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a live program with no "Partner allows cashback" answer moved to Primary > then it is refused with the code the page knows', async () => {
      patchOffer(APP, { cashback_allowed: null });

      const attempt = service.setOrder(
        String(SHOPEE),
        'TH',
        String(APP),
        0,
        HQ_ACCESS,
        ACTOR,
      );

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toMatchObject({
        response: expect.objectContaining({
          code: 'CASHBACK_ALLOWED_UNANSWERED',
        }),
      });
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the Primary moved down onto a program that is not live > then it is refused, naming that program', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, NEW, APP, KOL]);

      await expect(
        service.setOrder(
          String(SHOPEE),
          'TH',
          String(CPS),
          3,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        'Shopee TH NEW would be the Primary. Only a live programme can be the Primary. Switch it on first.',
      );
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a saved order whose Primary is paused > then the other places can still be changed', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP, KOL, NEW]);
      patchOffer(CPS, { partner_availability: 'unavailable' });

      await service.setOrder(
        String(SHOPEE),
        'TH',
        String(KOL),
        1,
        HQ_ACCESS,
        ACTOR,
      );

      const write = brandWrite();
      expect(write.mainLinks).toBeUndefined();
      expect(write.orders?.[0].offer_ids).toEqual([CPS, KOL, APP, NEW]);
      // The Primary is paused and the new 2nd (KOL) is switched off, so the
      // 3rd is the one members get.
      expect(write.orders?.[0].in_use_offer_id).toEqual(APP);
    });

    it('given a country with no Primary yet > then only a move to Primary is taken', async () => {
      await expect(
        service.setOrder(
          String(LAZADA),
          'TH',
          String(LAZ_INV),
          1,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(
        'Choose the Primary in Thailand first. Then set 2nd, 3rd and so on.',
      );
      expect(brandModel.updateOne).not.toHaveBeenCalled();

      await service.setOrder(
        String(LAZADA),
        'TH',
        String(LAZ_AT),
        0,
        HQ_ACCESS,
        ACTOR,
      );
      expect(brandWrite().orders?.[0].offer_ids).toEqual([LAZ_AT, LAZ_INV]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: 'Made Lazada TH - App primary in Thailand',
        }),
      );
    });

    it('given a saved order and the program already in that place > then nothing is written or logged', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP, KOL, NEW]);

      const page = await service.setOrder(
        String(SHOPEE),
        'TH',
        String(APP),
        1,
        HQ_ACCESS,
        ACTOR,
      );

      expect(brandModel.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
      expect(page.programmes[1].offer_id).toBe(String(APP));
    });

    it('given a country with no Primary yet and Make primary on the first program listed > then it is saved as the Primary (#4537 review)', async () => {
      // Today's list order puts the best rate first: Lazada TH - CPS (8.5).
      const before = await service.get(String(LAZADA), 'TH', HQ_ACCESS);
      expect(before.programmes[0].offer_id).toBe(String(LAZ_INV));

      await service.setOrder(
        String(LAZADA),
        'TH',
        String(LAZ_INV),
        0,
        HQ_ACCESS,
        ACTOR,
      );

      const write = brandWrite();
      expect(write.mainLinks).toEqual([
        expect.objectContaining({ country: 'TH', offer_id: LAZ_INV }),
      ]);
      expect(write.orders).toEqual([
        expect.objectContaining({
          country: 'TH',
          offer_ids: [LAZ_INV, LAZ_AT],
          in_use_offer_id: LAZ_INV,
        }),
      ]);
      expect(activity.append).toHaveBeenCalledTimes(1);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: 'Made Lazada TH - CPS primary in Thailand',
          metadata: expect.objectContaining({
            place: 0,
            previous_place: 0,
            primary_offer_id: String(LAZ_INV),
            previous_primary_offer_id: null,
          }),
        }),
      );
    });

    it('given an order not saved yet and a program kept in its place > then the order is saved as shown, so a takeover can follow it', async () => {
      await service.setOrder(
        String(SHOPEE),
        'TH',
        String(APP),
        1,
        HQ_ACCESS,
        ACTOR,
      );

      const write = brandWrite();
      // The Primary does not change, so the main link is not written again.
      expect(write.mainLinks).toBeUndefined();
      expect(write.orders).toEqual([
        expect.objectContaining({
          offer_ids: [CPS, APP, KOL, NEW],
          in_use_offer_id: CPS,
        }),
      ]);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.program_order.set',
          summary:
            'Saved the order in Thailand as shown, with Shopee TH - CPS primary',
        }),
      );
    });

    it('given an order not saved yet whose Primary has no "Partner allows cashback" answer > then saving it is refused, naming the Primary', async () => {
      // A main-link pick from before the question: kept, but an order saved
      // now must pass the Primary's checks.
      patchOffer(CPS, { cashback_allowed: null });

      const attempt = service.setOrder(
        String(SHOPEE),
        'TH',
        String(NEW),
        1,
        HQ_ACCESS,
        ACTOR,
      );

      await expect(attempt).rejects.toThrow(
        'Shopee TH - CPS is the Primary. Answer "Partner allows cashback" (Yes or No) on this programme before it can be the Primary.',
      );
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given an admin limited to Thailand moving the Primary down onto a program that also works in Singapore > then it is refused, since that program would be the Primary', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP, KOL, NEW]);
      patchOffer(APP, { countries_iso: ['TH', 'SG'] });

      await expect(
        service.setOrder(String(SHOPEE), 'TH', String(CPS), 2, TH_ONLY, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given a place past the last program > then it is refused', async () => {
      await expect(
        service.setOrder(
          String(SHOPEE),
          'TH',
          String(APP),
          4,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('Pick a place from Primary to 4th.');
      expect(brandModel.updateOne).not.toHaveBeenCalled();
    });

    it('given the All tab > then it is refused, since an order is per country', async () => {
      await expect(
        service.setOrder(
          String(SHOPEE),
          'ALL',
          String(APP),
          0,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('given a program of another country or brand > then it is not found', async () => {
      await expect(
        service.setOrder(
          String(SHOPEE),
          'TH',
          String(SG_CPS),
          0,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.setOrder(
          String(SHOPEE),
          'TH',
          String(LAZ_AT),
          0,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('given an admin limited to Singapore > then a Thai order is refused', async () => {
      await expect(
        service.setOrder(String(SHOPEE), 'TH', String(APP), 0, SG_ONLY, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('setMainLink keeps a saved order in step', () => {
    it('given a saved order and Make main link on that country > then the new main link moves to Primary in the same write', async () => {
      saveOrder(SHOPEE, 'TH', [CPS, APP, KOL, NEW]);

      await service.setMainLink(
        String(SHOPEE),
        'TH',
        String(APP),
        HQ_ACCESS,
        ACTOR,
      );

      const write = brandWrite();
      expect(write.mainLinks?.[0]).toMatchObject({ offer_id: APP });
      expect(write.ordersCleared).toEqual(['TH']);
      expect(write.orders?.[0].offer_ids).toEqual([APP, CPS, KOL, NEW]);
      expect(write.orders?.[0].in_use_offer_id).toEqual(APP);
    });

    it('given Make main link on a country tab > then the history says it in the drawing’s words, naming the old Primary', async () => {
      await service.setMainLink(
        String(SHOPEE),
        'TH',
        String(APP),
        HQ_ACCESS,
        ACTOR,
      );

      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'brand.main_link.set',
          summary:
            'Made Shopee TH - App primary in Thailand (was Shopee TH - CPS)',
        }),
      );
    });

    it('given Make main link on the All tab > then the history names every country it is primary in', async () => {
      patchOffer(APP, { countries_iso: ['TH', 'SG'] });

      await service.setMainLink(
        String(SHOPEE),
        'ALL',
        String(APP),
        HQ_ACCESS,
        ACTOR,
      );

      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: 'Made Shopee TH - App primary in Singapore and Thailand',
        }),
      );
    });

    it('given no saved order > then Make main link saves no order, as before', async () => {
      await service.setMainLink(
        String(SHOPEE),
        'TH',
        String(APP),
        HQ_ACCESS,
        ACTOR,
      );

      expect(brandWrite().orders).toBeUndefined();
    });
  });
});
