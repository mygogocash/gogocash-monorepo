import { readFileSync } from 'node:fs';
import path from 'node:path';

import { ConflictException, NotFoundException } from '@nestjs/common';
import { type ClientSession } from 'mongoose';

import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { HQ_ACCESS } from '../scope/admin-geo-scope';
import type { BrandPagesPort, SystemPick } from './brand-pages.port';
import {
  BrandPagesService,
  MAIN_LINK_AUTO_PICK_SET_BY,
} from './brand-pages.service';

/**
 * #6402 Part 40a: `BrandPagesService` on `BrandPagesPort` alone. A stub of
 * the port answers plain rows (ids as text, as every adapter does), so these
 * cases show what the service hands the port, and what it does with each
 * named answer: the token on the Brand info write only in the enforced world,
 * the slug check and the slug write's `'missing'`, the order and main-link
 * writes with text ids, and the system's pick saved under its guard and taken
 * back when Top Brands cannot follow.
 */
const hex = (n: number, prefix: string) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const BRAND = hex(1, '64f0b2');
const OTHER_BRAND = hex(2, '64f0b2');
const CPS = hex(1, '64f0a1');
const APP = hex(2, '64f0a1');
const KOL = hex(3, '64f0a1');
const LOOSE = hex(4, '64f0a1');

const SESSION = { transaction: { isActive: true } } as unknown as ClientSession;
const NOW = new Date('2026-11-15T05:00:00.000Z');
const ACTOR = { id: 'admin-1', label: 'synthetic-admin@example.invalid' };

const LIVE = {
  source: 'involve',
  cashback_allowed: true,
  partner_last_sync_state: 'succeeded',
  countries_iso: ['TH'],
  validation_terms: 60,
  payment_terms: 45,
};

type Row = Record<string, unknown> & { _id: string };

function offers(): Row[] {
  return [
    {
      _id: CPS,
      brand_id: BRAND,
      offer_name: 'Synthetic TH - CPS',
      commission_store: 15,
      ...LIVE,
    },
    {
      _id: APP,
      brand_id: BRAND,
      offer_name: 'Synthetic TH - App',
      commission_store: 3.5,
      ...LIVE,
    },
    {
      _id: KOL,
      brand_id: BRAND,
      offer_name: 'Synthetic TH - KOL',
      commission_store: 2,
      ...LIVE,
    },
    {
      _id: LOOSE,
      brand_id: null,
      offer_name: 'Synthetic Loose Link',
      commission_store: 1,
      ...LIVE,
    },
  ];
}

function brands(extra: Record<string, unknown> = {}): Row[] {
  return [
    {
      _id: BRAND,
      brand_name: 'Synthetic Brand',
      brand_slug: 'synthetic-brand',
      ...extra,
    },
    { _id: OTHER_BRAND, brand_name: 'Synthetic Other', brand_slug: 'other' },
  ];
}

type PortStub = { [K in keyof BrandPagesPort]: jest.Mock };

function portOn(stored: { offers: Row[]; brands: Row[] }): PortStub {
  return {
    everyOffer: jest.fn(async () => stored.offers),
    brandsByIds: jest.fn(async (ids: string[]) =>
      stored.brands.filter((b) => ids.includes(b._id)),
    ),
    brandForPage: jest.fn(
      async (id: string) => stored.brands.find((b) => b._id === id) ?? null,
    ),
    offersOfBrand: jest.fn(async (id: string) =>
      stored.offers.filter((o) => o.brand_id === id),
    ),
    slugTakenByAnotherBrand: jest.fn(async () => false),
    unarchivedCouponsOf: jest.fn(async () => []),
    firstFeeRate: jest.fn(async () => ({ _id: 'fee', system: 30 })),
    writeBrandSlug: jest.fn(async () => 'written'),
    writeBrandInfo: jest.fn(async () => undefined),
    replaceProgramOrder: jest.fn(async () => undefined),
    replaceMainLinks: jest.fn(async () => undefined),
    saveSystemPick: jest.fn(async () => true),
    takeBackSystemPick: jest.fn(async () => undefined),
    brandsWithSavedProgramOrders: jest.fn(async () => []),
    brandForProgramTakeover: jest.fn(async () => null),
    offersForProgramTakeover: jest.fn(async () => []),
    multiLinkAutoPickCandidates: jest.fn(async () => []),
    brandIdsOfOffers: jest.fn(async () => []),
    brandIdOfOffer: jest.fn(async () => null),
    brandsWithOfferInProgramOrders: jest.fn(async () => []),
    moveProgramInUseSnapshot: jest.fn(async () => false),
  };
}

/** Every BSON value in what the service handed the port, at any depth. */
function bsonValues(value: unknown): unknown[] {
  if (value === null || typeof value !== 'object') return [];
  if ('_bsontype' in value) return [value];
  if (value instanceof Date) return [];
  return Object.values(value).flatMap(bsonValues);
}

describe('BrandPagesService on BrandPagesPort (#6402 Part 40a)', () => {
  let stored: { offers: Row[]; brands: Row[] };
  let port: PortStub;
  let adminService: { updateOffer: jest.Mock };
  let activity: { append: jest.Mock };
  let categoryIntegrity: {
    withNormalWrite: jest.Mock;
    withIntegrityMutationWithTx: jest.Mock;
  };
  let token: TransactionToken | undefined;
  let service: BrandPagesService;

  const useEnforcedWrites = () =>
    categoryIntegrity.withNormalWrite.mockImplementation(({ enforced }) =>
      enforced(),
    );

  beforeEach(() => {
    stored = { offers: offers(), brands: brands() };
    port = portOn(stored);
    adminService = { updateOffer: jest.fn().mockResolvedValue({}) };
    activity = { append: jest.fn().mockResolvedValue(undefined) };
    token = undefined;
    categoryIntegrity = {
      withNormalWrite: jest.fn(({ legacy }) => legacy()),
      withIntegrityMutationWithTx: jest.fn((work) => {
        token = mongoTokenFor(SESSION);
        return work(token);
      }),
    };
    service = new BrandPagesService(
      port as unknown as BrandPagesPort,
      adminService as never,
      activity as never,
      categoryIntegrity as never,
    );
  });

  describe('what crosses the port', () => {
    it('gets ids as text and no BSON value, on every call of every route and of the daily pick', async () => {
      stored.brands = brands({
        main_links: [
          { country: 'TH', offer_id: CPS, set_by: 'a', set_at: NOW },
        ],
      });
      await service.list({ country: 'TH' }, HQ_ACCESS);
      await service.summary({ country: 'TH' }, HQ_ACCESS, NOW);
      await service.get(BRAND, 'TH', HQ_ACCESS);
      await service.updateInfo(
        BRAND,
        'TH',
        { name: 'Synthetic Renamed', slug: 'synthetic-new' },
        HQ_ACCESS,
        ACTOR,
      );
      await service.setMainLink(BRAND, 'TH', APP, HQ_ACCESS, ACTOR);
      stored.brands = brands();
      await service.autoPickMainLinks(BRAND, ['TH'], { apply: true, now: NOW });

      const calls = Object.values(port).flatMap((mock) => mock.mock.calls);
      expect(calls.length).toBeGreaterThan(10);
      expect(calls.flatMap((args) => bsonValues(args))).toEqual([]);
    });
  });

  describe('the reads', () => {
    it('reads the list from every offer, then the brands of the tab by their ids as text', async () => {
      await service.list({ country: 'TH' }, HQ_ACCESS);

      expect(port.everyOffer).toHaveBeenCalledTimes(1);
      expect(port.everyOffer).toHaveBeenCalledWith();
      expect(port.brandsByIds).toHaveBeenCalledWith([BRAND]);
    });

    it('reads the summary from the same one read of every offer', async () => {
      await service.summary({ country: 'TH' }, HQ_ACCESS, NOW);

      expect(port.everyOffer).toHaveBeenCalledTimes(1);
      expect(port.brandsByIds).toHaveBeenCalledWith([BRAND]);
    });

    it('reads the page from the brand, its links, their coupons and the fee', async () => {
      await service.get(BRAND, 'TH', HQ_ACCESS);

      expect(port.brandForPage).toHaveBeenCalledWith(BRAND);
      expect(port.offersOfBrand).toHaveBeenCalledWith(BRAND);
      expect(port.unarchivedCouponsOf).toHaveBeenCalledWith([CPS, APP, KOL]);
      expect(port.firstFeeRate).toHaveBeenCalledWith();
    });

    it('answers 404 for a brand the port does not have, and reads none of its links', async () => {
      await expect(
        service.get(hex(9, '64f0b2'), 'TH', HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(port.offersOfBrand).not.toHaveBeenCalled();
    });
  });

  describe('the Brand info write', () => {
    it('is one write of the fields with null before the save switch is on, and no transaction', async () => {
      await service.updateInfo(
        BRAND,
        'TH',
        { name: 'Synthetic Renamed', platform: true },
        HQ_ACCESS,
        ACTOR,
      );

      expect(port.writeBrandInfo).toHaveBeenCalledTimes(1);
      expect(port.writeBrandInfo).toHaveBeenCalledWith(
        [CPS, APP, KOL],
        { offer_name_display: 'Synthetic Renamed', is_platform: true },
        null,
      );
      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).not.toHaveBeenCalled();
    });

    it("runs in one fenced transaction once the switch is on, with that run's token", async () => {
      useEnforcedWrites();

      await service.updateInfo(
        BRAND,
        'TH',
        { name: 'Synthetic Renamed' },
        HQ_ACCESS,
        ACTOR,
      );

      expect(
        categoryIntegrity.withIntegrityMutationWithTx,
      ).toHaveBeenCalledTimes(1);
      expect(port.writeBrandInfo).toHaveBeenCalledTimes(1);
      const [ids, patch, tx] = port.writeBrandInfo.mock.calls[0];
      expect(ids).toEqual([CPS, APP, KOL]);
      expect(patch).toEqual({ offer_name_display: 'Synthetic Renamed' });
      expect(tx).toBeDefined();
      expect(tx).toBe(token);
    });

    it('passes a failure of the write on, and writes no history line for fields it did not save', async () => {
      port.writeBrandInfo.mockRejectedValueOnce(new Error('store down'));

      await expect(
        service.updateInfo(
          BRAND,
          'TH',
          { name: 'Synthetic Renamed' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow('store down');
      expect(activity.append).not.toHaveBeenCalled();
    });
  });

  describe('the slug', () => {
    it("is checked against other brands by the brand's id, and a slug another brand holds is refused with 409 before any write", async () => {
      port.slugTakenByAnotherBrand.mockResolvedValueOnce(true);

      await expect(
        service.updateInfo(
          BRAND,
          'TH',
          { slug: 'Synthetic New' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(port.slugTakenByAnotherBrand).toHaveBeenCalledWith(
        'synthetic-new',
        BRAND,
      );
      expect(port.writeBrandSlug).not.toHaveBeenCalled();
      expect(port.writeBrandInfo).not.toHaveBeenCalled();
    });

    it('is written with the old slug kept as a retired one', async () => {
      await service.updateInfo(
        BRAND,
        'TH',
        { slug: 'synthetic-new' },
        HQ_ACCESS,
        ACTOR,
      );

      expect(port.writeBrandSlug).toHaveBeenCalledWith(BRAND, 'synthetic-new', [
        'synthetic-brand',
      ]);
    });

    it("answers 404 when the write finds no brand ('missing')", async () => {
      port.writeBrandSlug.mockResolvedValueOnce('missing');

      await expect(
        service.updateInfo(
          BRAND,
          'TH',
          { slug: 'synthetic-new' },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toThrow(new NotFoundException('Brand not found.'));
    });
  });

  describe('the main link and the order', () => {
    it('saves Make main link as one main-link write, with text ids', async () => {
      stored.brands = brands({
        main_links: [
          { country: 'TH', offer_id: CPS, set_by: 'a', set_at: NOW },
        ],
      });

      await service.setMainLink(BRAND, 'TH', APP, HQ_ACCESS, ACTOR);

      expect(port.replaceMainLinks).toHaveBeenCalledTimes(1);
      const [brandId, change] = port.replaceMainLinks.mock.calls[0];
      expect(brandId).toBe(BRAND);
      expect(change).toEqual({
        cleared: ['TH'],
        mainLinks: [
          {
            country: 'TH',
            offer_id: APP,
            set_by: ACTOR.label,
            set_at: expect.any(Date),
          },
        ],
        orders: [],
      });
      expect(port.replaceProgramOrder).not.toHaveBeenCalled();
    });

    it('saves an order move that keeps the Primary as one order write, with text ids', async () => {
      stored.brands = brands({
        main_links: [
          { country: 'TH', offer_id: CPS, set_by: 'a', set_at: NOW },
        ],
        program_orders: [
          {
            country: 'TH',
            offer_ids: [CPS, APP, KOL],
            in_use_offer_id: CPS,
            set_by: 'a',
            set_at: NOW,
          },
        ],
      });

      await service.setOrder(BRAND, 'TH', KOL, 1, HQ_ACCESS, ACTOR);

      expect(port.replaceProgramOrder).toHaveBeenCalledTimes(1);
      expect(port.replaceProgramOrder).toHaveBeenCalledWith(BRAND, {
        country: 'TH',
        offer_ids: [CPS, KOL, APP],
        in_use_offer_id: CPS,
        set_by: ACTOR.label,
        set_at: expect.any(Date),
      });
      expect(port.replaceMainLinks).not.toHaveBeenCalled();
    });

    it('puts Top Brands back and passes the failure on when the main-link write fails', async () => {
      stored.offers = offers().map((o) =>
        o._id === CPS ? { ...o, extra_store: true } : o,
      );
      stored.brands = brands({
        main_links: [
          { country: 'TH', offer_id: CPS, set_by: 'a', set_at: NOW },
        ],
      });
      port.replaceMainLinks.mockRejectedValueOnce(new Error('store down'));

      await expect(
        service.setMainLink(BRAND, 'TH', APP, HQ_ACCESS, ACTOR),
      ).rejects.toThrow('store down');
      expect(
        adminService.updateOffer.mock.calls.map(([id, patch]) => [id, patch]),
      ).toEqual([
        [CPS, { extra_store: false }],
        [APP, { extra_store: true }],
        [APP, { extra_store: false }],
        [CPS, { extra_store: true }],
      ]);
      expect(activity.append).not.toHaveBeenCalled();
    });
  });

  describe("the system's daily pick", () => {
    const pickOf = (offer: string): SystemPick => ({
      country: 'TH',
      offer_id: offer,
      set_by: MAIN_LINK_AUTO_PICK_SET_BY,
      set_at: NOW,
    });

    it('is saved under its guard: nobody chose for the country, no brand-wide pick of a link that works there', async () => {
      const [result] = await service.autoPickMainLinks(BRAND, ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(result.applied).toBe(true);
      expect(port.saveSystemPick).toHaveBeenCalledWith(BRAND, pickOf(CPS), {
        brandWide: 'ALL',
        offerIds: [CPS, APP, KOL],
      });
      expect(port.brandForPage).toHaveBeenCalledTimes(2);
      expect(activity.append).toHaveBeenCalledTimes(1);
    });

    it('is not applied when the guard no longer holds: no history line, no second read', async () => {
      port.saveSystemPick.mockResolvedValueOnce(false);

      const [result] = await service.autoPickMainLinks(BRAND, ['TH'], {
        apply: true,
        now: NOW,
      });

      expect(result.applied).toBe(false);
      expect(port.brandForPage).toHaveBeenCalledTimes(1);
      expect(activity.append).not.toHaveBeenCalled();
      expect(port.takeBackSystemPick).not.toHaveBeenCalled();
    });

    it('is taken back, exactly that pick, and the failure passed on, when Top Brands cannot follow', async () => {
      stored.offers = offers().map((o) =>
        o._id === KOL ? { ...o, extra_store: true } : o,
      );
      adminService.updateOffer.mockRejectedValue(
        new Error('Top Brands is full'),
      );
      port.saveSystemPick.mockImplementationOnce(async () => {
        stored.brands = brands({
          main_links: [
            { country: 'TH', offer_id: CPS, set_by: 'the system', set_at: NOW },
          ],
        });
        return true;
      });

      await expect(
        service.autoPickMainLinks(BRAND, ['TH'], { apply: true, now: NOW }),
      ).rejects.toThrow('Top Brands is full');
      expect(port.takeBackSystemPick).toHaveBeenCalledTimes(1);
      expect(port.takeBackSystemPick).toHaveBeenCalledWith(BRAND, pickOf(CPS));
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('saves nothing on a dry run', async () => {
      const [result] = await service.autoPickMainLinks(BRAND, ['TH'], {
        apply: false,
        now: NOW,
      });

      expect(result.offer_id).toBe(CPS);
      expect(result.applied).toBe(false);
      expect(port.saveSystemPick).not.toHaveBeenCalled();
    });

    it('passes replacing guard and restores previous pick when replacing a prior system pick and Top Brands fails (#3883 Option A)', async () => {
      const prev = {
        country: 'TH',
        offer_id: APP,
        set_by: MAIN_LINK_AUTO_PICK_SET_BY,
        set_at: new Date('2026-11-14T05:00:00.000Z'),
      };
      stored.brands = brands({ main_links: [prev] });
      stored.offers = offers().map((o) =>
        o._id === KOL ? { ...o, extra_store: true } : o,
      );
      adminService.updateOffer.mockRejectedValue(
        new Error('Top Brands is full'),
      );
      port.saveSystemPick.mockImplementationOnce(async () => {
        stored.brands = brands({ main_links: [pickOf(CPS)] });
        return true;
      });

      await expect(
        service.autoPickMainLinks(BRAND, ['TH'], { apply: true, now: NOW }),
      ).rejects.toThrow('Top Brands is full');

      expect(port.saveSystemPick).toHaveBeenCalledWith(BRAND, pickOf(CPS), {
        brandWide: 'ALL',
        offerIds: [CPS, APP, KOL],
        replacing: [prev],
      });
      expect(port.takeBackSystemPick).toHaveBeenCalledWith(BRAND, pickOf(CPS), [
        prev,
      ]);
      expect(activity.append).not.toHaveBeenCalled();
    });
  });

  describe('the service file', () => {
    const source = readFileSync(
      path.join(__dirname, 'brand-pages.service.ts'),
      'utf8',
    );

    it('injects no model and takes no session: every store call is a port call', () => {
      expect(source).not.toMatch(/@nestjs\/mongoose/);
      expect(source).not.toMatch(/InjectModel|getModelToken|Model</);
      expect(source).not.toMatch(/mongoSessionOf|ClientSession/);
      expect(source).not.toMatch(/withIntegrityMutation\(/);
      expect(source).not.toMatch(/\bthis\.\w*Model\b/);
      expect(source).toMatch(/withIntegrityMutationWithTx\(/);
    });
  });
});
