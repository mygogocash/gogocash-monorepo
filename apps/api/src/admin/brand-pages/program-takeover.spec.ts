import { Types } from 'mongoose';

import { MongoBrandPagesAdapter } from './brand-pages.mongo.adapter';
import type { BrandPagesPort } from './brand-pages.port';
import {
  ProgramTakeoverService,
  TAKEOVER_ACTION,
  takeoverSummary,
} from './program-takeover';
import { FakeBrandPagesStore } from './testing/fake-brand-pages-models';

/**
 * #4537: when the program members get changes by itself (the Primary is
 * paused, switched off, set to cashback not allowed or its taps fail, or it
 * works again), the brand history says so, marked as the system, with why.
 */

describe('takeoverSummary (#4537)', () => {
  const base = {
    country: 'TH',
    previous: 'Shopee TH - App',
    next: 'Shopee TH - CPS',
    nextPlace: 1,
  };

  it.each([
    [
      'paused_by_partner',
      'Shopee TH - App was paused by the partner, so Shopee TH - CPS (2nd) took over in Thailand',
    ],
    [
      'taps_failing',
      'Taps on Shopee TH - App kept failing, so Shopee TH - CPS (2nd) took over in Thailand',
    ],
    [
      'switched_off',
      'Shopee TH - App was switched off, so Shopee TH - CPS (2nd) took over in Thailand',
    ],
    [
      'cashback_not_allowed',
      'The partner does not allow cashback on Shopee TH - App, so Shopee TH - CPS (2nd) took over in Thailand',
    ],
    [
      'cashback_unanswered',
      '"Partner allows cashback" is not answered on Shopee TH - App, so Shopee TH - CPS (2nd) took over in Thailand',
    ],
    [
      'rejected',
      'Shopee TH - App was rejected, so Shopee TH - CPS (2nd) took over in Thailand',
    ],
    [
      'waiting_for_review',
      'Shopee TH - App is waiting for review, so Shopee TH - CPS (2nd) took over in Thailand',
    ],
    [
      'gone',
      'Shopee TH - App no longer works in Thailand, so Shopee TH - CPS (2nd) took over',
    ],
  ] as const)('given %s > then the line says why', (reason, line) => {
    expect(takeoverSummary({ ...base, reason })).toBe(line);
  });

  it('given programs between that cannot serve either > then each is named with its reason, so no program is blamed for another’s switch (#4537 review)', () => {
    expect(
      takeoverSummary({
        country: 'TH',
        previous: 'Shopee TH - App',
        next: 'Shopee TH - KOL',
        nextPlace: 2,
        reason: 'taps_failing',
        skipped: [{ name: 'Shopee TH - CPS', reason: 'paused_by_partner' }],
      }),
    ).toBe(
      'Taps on Shopee TH - App kept failing and Shopee TH - CPS was paused by the partner, so Shopee TH - KOL (3rd) took over in Thailand',
    );
    expect(
      takeoverSummary({
        country: 'TH',
        previous: 'Shopee TH - App',
        next: 'Shopee TH - KOL',
        nextPlace: 3,
        reason: 'switched_off',
        skipped: [
          { name: 'Shopee TH - CPS', reason: 'taps_failing' },
          { name: 'Shopee TH - Mall', reason: 'cashback_not_allowed' },
        ],
      }),
    ).toBe(
      'Shopee TH - App was switched off, taps on Shopee TH - CPS kept failing and the partner does not allow cashback on Shopee TH - Mall, so Shopee TH - KOL (4th) took over in Thailand',
    );
  });

  it('given no program left to take over > then the line says so', () => {
    expect(
      takeoverSummary({
        ...base,
        next: null,
        nextPlace: null,
        reason: 'paused_by_partner',
      }),
    ).toBe(
      'Shopee TH - App was paused by the partner, and no other program in Thailand can take over',
    );
  });

  it('given the Primary working again > then it says the Primary took back over', () => {
    expect(
      takeoverSummary({
        country: 'TH',
        previous: 'Shopee TH - CPS',
        next: 'Shopee TH - App',
        nextPlace: 0,
        reason: 'works_again',
      }),
    ).toBe(
      'Shopee TH - App (Primary) works again, so it took over from Shopee TH - CPS in Thailand',
    );
  });

  it('given nothing was in use before > then it names the one now in use', () => {
    expect(
      takeoverSummary({
        country: 'TH',
        previous: null,
        next: 'Shopee TH - CPS',
        nextPlace: 1,
        reason: 'none_in_use',
      }),
    ).toBe(
      'Shopee TH - CPS (2nd) took over in Thailand, where no program was in use',
    );
  });
});

describe('ProgramTakeoverService (#4537)', () => {
  const SHOPEE = new Types.ObjectId();
  const APP = new Types.ObjectId();
  const CPS = new Types.ObjectId();
  const KOL = new Types.ObjectId();
  const SET_AT = new Date('2026-10-10T08:02:00.000Z');

  type Row = Record<string, unknown> & { _id: string; brand_id: string };
  let offers: Row[];
  let brand: Record<string, unknown> | null;
  let port: jest.Mocked<
    Pick<
      BrandPagesPort,
      | 'brandForProgramTakeover'
      | 'offersForProgramTakeover'
      | 'moveProgramInUseSnapshot'
      | 'brandsWithSavedProgramOrders'
      | 'brandIdsOfOffers'
      | 'brandIdOfOffer'
      | 'brandsWithOfferInProgramOrders'
    >
  >;
  let activity: { append: jest.Mock; onAppended: jest.Mock };
  let service: ProgramTakeoverService;

  const live = (id: Types.ObjectId, name: string, rate: number): Row => ({
    _id: String(id),
    brand_id: String(SHOPEE),
    offer_name: name,
    source: 'involve',
    commission_store: rate,
    cashback_allowed: true,
    countries_iso: ['TH'],
    validation_terms: 60,
    payment_terms: 45,
  });
  const patch = (id: Types.ObjectId, fields: Record<string, unknown>) =>
    Object.assign(
      offers.find((o) => o._id === String(id))!,
      fields,
    );
  const order = (inUse: Types.ObjectId | null | undefined) => {
    const entry: Record<string, unknown> = {
      country: 'TH',
      offer_ids: [String(APP), String(CPS), String(KOL)],
      set_by: 'nok.s',
      set_at: SET_AT,
    };
    if (inUse !== undefined) {
      entry.in_use_offer_id = inUse ? String(inUse) : null;
    }
    brand = {
      _id: String(SHOPEE),
      brand_name: 'Shopee',
      program_orders: [entry],
    };
  };

  beforeEach(() => {
    offers = [
      live(APP, 'Shopee TH - App', 3.5),
      live(CPS, 'Shopee TH - CPS', 15),
      live(KOL, 'Shopee TH - KOL', 12),
    ];
    order(APP);
    port = {
      brandForProgramTakeover: jest.fn(async (id) => {
        if (!brand || brand._id !== id) return null;
        return {
          _id: String(brand._id),
          brand_name: brand.brand_name as string,
          program_orders: brand.program_orders as never,
        };
      }),
      offersForProgramTakeover: jest.fn(async (_brandId: string) => offers),
      moveProgramInUseSnapshot: jest.fn().mockResolvedValue(true),
      brandsWithSavedProgramOrders: jest.fn(async () =>
        brand?.program_orders ? [String(SHOPEE)] : [],
      ),
      brandIdsOfOffers: jest.fn(async (ids) =>
        offers
          .filter((o) => ids.includes(o._id))
          .map((o) => o.brand_id)
          .filter(Boolean),
      ),
      brandIdOfOffer: jest.fn(async (id) => {
        const row = offers.find((o) => o._id === id);
        return row?.brand_id ?? null;
      }),
      brandsWithOfferInProgramOrders: jest.fn(async (_offerId: string) => [
        String(SHOPEE),
      ]),
    };
    activity = {
      append: jest.fn().mockResolvedValue(undefined),
      onAppended: jest.fn(() => jest.fn()),
    };
    service = new ProgramTakeoverService(
      port as unknown as BrandPagesPort,
      activity as never,
    );
  });

  /** The snapshot write: which program it expects and which it records. */
  const snapshotWrite = () => {
    expect(port.moveProgramInUseSnapshot).toHaveBeenCalledTimes(1);
    const [brandId, snapshot] = port.moveProgramInUseSnapshot.mock.calls[0];
    const nextStored =
      snapshot.nextInUseOfferId === null
        ? null
        : new Types.ObjectId(snapshot.nextInUseOfferId);
    return {
      filter: { _id: new Types.ObjectId(brandId) },
      update: {
        $set: { 'program_orders.$[o].in_use_offer_id': nextStored },
      },
      arrayFilters: {
        'o.country': snapshot.country,
        'o.set_at': snapshot.setAt,
        'o.in_use_offer_id': snapshot.knownPrevious
          ? snapshot.previousInUseOfferId
            ? new Types.ObjectId(snapshot.previousInUseOfferId)
            : null
          : { $exists: false },
      },
    };
  };

  describe('check', () => {
    it('given the Primary paused by the partner > then the 2nd takes over and the history says so, by the system', async () => {
      patch(APP, {
        partner_availability: 'unavailable',
        partner_hidden_reason: 'link_paused',
      });

      await service.check(String(SHOPEE));

      const write = snapshotWrite();
      expect(write.filter).toEqual({ _id: SHOPEE });
      expect(write.update).toEqual({
        $set: { 'program_orders.$[o].in_use_offer_id': CPS },
      });
      // Only the entry still recording the Primary in use is moved on, so two
      // processes hearing the same pause write one line between them.
      expect(write.arrayFilters).toEqual({
        'o.country': 'TH',
        'o.set_at': SET_AT,
        'o.in_use_offer_id': APP,
      });
      expect(activity.append).toHaveBeenCalledTimes(1);
      expect(activity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'system',
          action: TAKEOVER_ACTION,
          entity_type: 'brand',
          entity_id: String(SHOPEE),
          summary:
            'Shopee TH - App was paused by the partner, so Shopee TH - CPS (2nd) took over in Thailand',
          metadata: expect.objectContaining({
            brand_id: String(SHOPEE),
            market: 'TH',
            country: 'TH',
            reason: 'paused_by_partner',
            offer_id: String(CPS),
            place: 1,
            previous_offer_id: String(APP),
            previous_place: 0,
          }),
        }),
      );
    });

    it('given the Primary’s taps failing (the circuit hid it) > then the reason is the taps', async () => {
      patch(APP, {
        partner_availability: 'unavailable',
        partner_hidden_reason: 'mint_failures',
        consecutive_mint_failures: 5,
      });

      await service.check(String(SHOPEE));

      expect(activity.append.mock.calls[0][0].summary).toBe(
        'Taps on Shopee TH - App kept failing, so Shopee TH - CPS (2nd) took over in Thailand',
      );
    });

    it('given the Primary’s taps failing with the row still live (a timeout does not hide it) > then the reason is the taps', async () => {
      patch(APP, {
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date(),
      });

      await service.check(String(SHOPEE));

      expect(activity.append.mock.calls[0][0]).toMatchObject({
        summary:
          'Taps on Shopee TH - App kept failing, so Shopee TH - CPS (2nd) took over in Thailand',
        metadata: { reason: 'taps_failing' },
      });
    });

    it('given the Primary’s taps failing and the 2nd paused too > then the line names both, not only the Primary (#4537 review)', async () => {
      patch(APP, {
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date(),
      });
      patch(CPS, {
        partner_availability: 'unavailable',
        partner_hidden_reason: 'link_paused',
      });

      await service.check(String(SHOPEE));

      expect(activity.append.mock.calls[0][0]).toMatchObject({
        summary:
          'Taps on Shopee TH - App kept failing and Shopee TH - CPS was paused by the partner, so Shopee TH - KOL (3rd) took over in Thailand',
        metadata: {
          reason: 'taps_failing',
          offer_id: String(KOL),
          skipped: [{ offer_id: String(CPS), reason: 'paused_by_partner' }],
        },
      });
    });

    it('given the Primary’s taps circuit cooldown passed > then it works again and takes back over (#4537 review)', async () => {
      order(CPS);
      patch(APP, {
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date(Date.now() - 7 * 60 * 60 * 1000),
      });

      await service.check(String(SHOPEE));

      expect(activity.append.mock.calls[0][0]).toMatchObject({
        summary:
          'Shopee TH - App (Primary) works again, so it took over from Shopee TH - CPS in Thailand',
      });
    });

    it('given the Primary switched off and the 2nd not answered > then the 3rd takes over', async () => {
      patch(APP, { disabled: true });
      patch(CPS, { cashback_allowed: null });

      await service.check(String(SHOPEE));

      expect(snapshotWrite().update).toEqual({
        $set: { 'program_orders.$[o].in_use_offer_id': KOL },
      });
      expect(activity.append.mock.calls[0][0].summary).toBe(
        'Shopee TH - App was switched off and "Partner allows cashback" is not answered on Shopee TH - CPS, so Shopee TH - KOL (3rd) took over in Thailand',
      );
    });

    it('given no program left that can serve > then the snapshot records none and the line says no one can take over', async () => {
      patch(APP, { cashback_allowed: false });
      patch(CPS, { disabled: true });
      patch(KOL, { disabled: true });

      await service.check(String(SHOPEE));

      expect(snapshotWrite().update).toEqual({
        $set: { 'program_orders.$[o].in_use_offer_id': null },
      });
      expect(activity.append.mock.calls[0][0].summary).toBe(
        'The partner does not allow cashback on Shopee TH - App, and no other program in Thailand can take over',
      );
    });

    it('given the Primary working again > then it takes back over from the 2nd', async () => {
      order(CPS);

      await service.check(String(SHOPEE));

      expect(snapshotWrite().arrayFilters['o.in_use_offer_id']).toEqual(CPS);
      expect(activity.append.mock.calls[0][0]).toMatchObject({
        summary:
          'Shopee TH - App (Primary) works again, so it took over from Shopee TH - CPS in Thailand',
        metadata: { reason: 'works_again', offer_id: String(APP) },
      });
    });

    it('given the program in use unchanged > then nothing is written', async () => {
      await service.check(String(SHOPEE));

      expect(port.moveProgramInUseSnapshot).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given another process already wrote this takeover > then no second line', async () => {
      patch(APP, { disabled: true });
      port.moveProgramInUseSnapshot.mockResolvedValue(false);

      await service.check(String(SHOPEE));

      expect(port.moveProgramInUseSnapshot).toHaveBeenCalledTimes(1);
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given an order saved before the snapshot existed > then the snapshot is recorded quietly, with no line', async () => {
      order(undefined);
      patch(APP, { disabled: true });

      await service.check(String(SHOPEE));

      expect(snapshotWrite().arrayFilters['o.in_use_offer_id']).toEqual({
        $exists: false,
      });
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('given a brand with no saved order > then its programs are not even read', async () => {
      brand = { _id: SHOPEE, brand_name: 'Shopee' };

      await service.check(String(SHOPEE));

      expect(port.offersForProgramTakeover).not.toHaveBeenCalled();
      expect(port.moveProgramInUseSnapshot).not.toHaveBeenCalled();
    });

    it('given a history line that cannot be saved > then the check does not throw', async () => {
      patch(APP, { disabled: true });
      activity.append.mockRejectedValue(new Error('mongo down'));

      await expect(service.check(String(SHOPEE))).resolves.toBeUndefined();
    });
  });

  describe('hearing the activity log', () => {
    it('registers on start, and on shutdown stops hearing and lets started checks finish', async () => {
      const stop = jest.fn();
      activity.onAppended.mockReturnValue(stop);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      port.brandForProgramTakeover.mockImplementationOnce(async () => {
        await held;
        return brand as never;
      });

      service.onModuleInit();
      expect(activity.onAppended).toHaveBeenCalledTimes(1);
      service.heard({
        action: 'brand.switched_on',
        entity_type: 'brand',
        entity_id: String(SHOPEE),
      });
      await new Promise((resolve) => setImmediate(resolve));
      let closed = false;
      const closing = service.onModuleDestroy().then(() => {
        closed = true;
      });
      expect(stop).toHaveBeenCalledTimes(1);
      await new Promise((resolve) => setImmediate(resolve));
      expect(closed).toBe(false);
      release();
      await closing;
      expect(port.offersForProgramTakeover).toHaveBeenCalledTimes(1);
    });

    it('given a partner pause of one of the brand’s programs > then that brand is checked', async () => {
      patch(APP, { partner_availability: 'unavailable' });

      service.heard({
        action: 'catalogue.brand_hidden',
        entity_type: 'offer',
        entity_id: String(APP),
        metadata: { brand_id: String(SHOPEE) },
      });
      await service.idle();

      expect(port.brandForProgramTakeover).toHaveBeenCalledWith(String(SHOPEE));
      expect(activity.append).toHaveBeenCalledTimes(1);
    });

    it('given an admin switching a program off with no brand in the event > then the program’s brand is looked up', async () => {
      patch(APP, { disabled: true });

      service.heard({
        action: 'offer.updated',
        entity_type: 'offer',
        entity_id: String(APP),
        metadata: {},
      });
      await service.idle();

      expect(port.brandIdOfOffer).toHaveBeenCalledWith(String(APP));
      expect(activity.append).toHaveBeenCalledTimes(1);
    });

    it('given a deleted program > then the brands whose order names it are checked', async () => {
      offers = offers.filter((o) => o._id !== String(APP));
      port.brandIdOfOffer.mockResolvedValue(null);

      service.heard({
        action: 'offer.deleted',
        entity_type: 'offer',
        entity_id: String(APP),
      });
      await service.idle();

      expect(port.brandsWithOfferInProgramOrders).toHaveBeenCalledWith(
        String(APP),
      );
      // A deleted program's name is gone with it.
      expect(activity.append.mock.calls[0][0].summary).toBe(
        'The program in use no longer works in Thailand, so Shopee TH - CPS (Primary) took over',
      );
    });

    it.each([
      'catalogue.brand_hidden',
      'catalogue.brand_returned',
      'offer.updated',
      'offer.approved',
      'offer.rejected',
      'offer.deleted',
      'offer.cashback_allowed.updated',
      'programme.auto_live.applied',
      'brand.switched_off',
      'brand.switched_on',
      'brand.grouping.applied',
      'brand.grouping.undone',
    ])('given %s > then the brand is checked', async (action) => {
      service.heard({
        action,
        entity_type: 'offer',
        entity_id: String(APP),
        metadata: { brand_id: String(SHOPEE) },
      });
      await service.idle();

      expect(port.brandForProgramTakeover).toHaveBeenCalledWith(String(SHOPEE));
    });

    it('given a grouping that moved programs out of other brands > then those brands are checked too, since their program in use may have left (#4537 review)', async () => {
      const TARGET = new Types.ObjectId();
      const OTHER = new Types.ObjectId();

      service.heard({
        action: 'brand.grouping.applied',
        entity_type: 'brand',
        entity_id: String(TARGET),
        metadata: {
          moved_from: [
            { offer_id: String(APP), brand_id: String(SHOPEE) },
            { offer_id: String(CPS), brand_id: String(OTHER) },
            { offer_id: String(KOL), brand_id: String(SHOPEE) },
          ],
        },
      });
      await service.idle();

      const checked = port.brandForProgramTakeover.mock.calls.map(([id]) =>
        String(id),
      );
      expect(checked.sort()).toEqual(
        [String(TARGET), String(SHOPEE), String(OTHER)].sort(),
      );
    });

    it('given a grouping undone > then the brands its programs went back to are checked too', async () => {
      const TARGET = new Types.ObjectId();
      port.brandIdsOfOffers.mockResolvedValueOnce([String(SHOPEE)]);

      service.heard({
        action: 'brand.grouping.undone',
        entity_type: 'brand',
        entity_id: String(TARGET),
        metadata: { reverted: [String(APP)] },
      });
      await service.idle();

      expect(port.brandIdsOfOffers).toHaveBeenCalledWith([String(APP)]);
      const checked = port.brandForProgramTakeover.mock.calls.map(([id]) =>
        String(id),
      );
      expect(checked.sort()).toEqual([String(TARGET), String(SHOPEE)].sort());
    });

    it('given the brand switched off > then the brand itself is checked', async () => {
      service.heard({
        action: 'brand.switched_off',
        entity_type: 'brand',
        entity_id: String(SHOPEE),
      });
      await service.idle();

      expect(port.brandForProgramTakeover).toHaveBeenCalledTimes(1);
    });

    it('given an event that cannot change who serves (a read, a rate note, its own line) > then nothing is checked', async () => {
      for (const action of [
        'offer.member_rate.above_partner',
        'brand.program_order.set',
        TAKEOVER_ACTION,
      ]) {
        service.heard({
          action,
          entity_type: 'brand',
          entity_id: String(SHOPEE),
        });
      }
      await service.idle();

      expect(port.brandForProgramTakeover).not.toHaveBeenCalled();
    });

    it('given a burst of pauses for one brand > then it is checked at most twice, never once per event', async () => {
      let release!: () => void;
      const first = new Promise<void>((resolve) => (release = resolve));
      port.brandForProgramTakeover
        .mockImplementationOnce(async () => {
          await first;
          return brand as never;
        })
        .mockImplementation(async () => brand as never);

      for (let i = 0; i < 5; i += 1) {
        service.heard({
          action: 'catalogue.brand_hidden',
          entity_type: 'offer',
          entity_id: String(APP),
          metadata: { brand_id: String(SHOPEE) },
        });
      }
      await new Promise((resolve) => setImmediate(resolve));
      release();
      await service.idle();

      expect(port.brandForProgramTakeover).toHaveBeenCalledTimes(2);
    });

    it('given a lookup that fails > then nothing throws', async () => {
      port.brandForProgramTakeover.mockRejectedValue(new Error('mongo down'));

      service.heard({
        action: 'brand.switched_on',
        entity_type: 'brand',
        entity_id: String(SHOPEE),
      });

      await expect(service.idle()).resolves.toBeUndefined();
    });
  });

  describe('the sweep (failing taps write no activity row)', () => {
    const cronEnabled = process.env.CRON_ENABLED;
    afterEach(() => {
      if (cronEnabled === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = cronEnabled;
    });

    it('checks every brand with a saved order, one at a time, so a takeover by failing taps reaches the history', async () => {
      delete process.env.CRON_ENABLED;
      const OTHER = new Types.ObjectId();
      port.brandsWithSavedProgramOrders.mockResolvedValue([
        String(SHOPEE),
        String(OTHER),
      ]);
      patch(APP, {
        consecutive_mint_failures: 10,
        mint_circuit_last_failure_at: new Date(),
      });

      await service.sweep();

      expect(port.brandsWithSavedProgramOrders).toHaveBeenCalledTimes(1);
      expect(
        port.brandForProgramTakeover.mock.calls.map(([id]) => String(id)),
      ).toEqual([String(SHOPEE), String(OTHER)]);
      expect(activity.append.mock.calls[0][0].summary).toBe(
        'Taps on Shopee TH - App kept failing, so Shopee TH - CPS (2nd) took over in Thailand',
      );
    });

    it('given the stack that does not own the jobs (CRON_ENABLED=false) > then it does nothing', async () => {
      process.env.CRON_ENABLED = 'false';

      await service.sweep();

      expect(port.brandsWithSavedProgramOrders).not.toHaveBeenCalled();
    });

    it('given a read that fails > then the sweep does not throw', async () => {
      delete process.env.CRON_ENABLED;
      port.brandsWithSavedProgramOrders.mockRejectedValue(
        new Error('mongo down'),
      );

      await expect(service.sweep()).resolves.toBeUndefined();
    });
  });
});

describe('ProgramTakeoverService gate conjuncts on FakeBrandPagesStore (#6402 Part 40b)', () => {
  const SHOPEE = new Types.ObjectId();
  const LAZADA = new Types.ObjectId();
  const APP = new Types.ObjectId();
  const CPS = new Types.ObjectId();
  const KOL = new Types.ObjectId();
  const LA_INV = new Types.ObjectId();
  const LA_AT = new Types.ObjectId();
  const SET_AT = new Date('2026-10-10T08:02:00.000Z');

  const offerDoc = (
    id: Types.ObjectId,
    brandId: Types.ObjectId,
    name: string,
    extra: Record<string, unknown> = {},
  ) => ({
    _id: id,
    brand_id: brandId,
    offer_name: name,
    source: 'involve',
    commission_store: 5,
    cashback_allowed: true,
    countries_iso: ['TH'],
    validation_terms: 60,
    payment_terms: 45,
    disabled: false,
    status: 'approved',
    partner_availability: 'available',
    ...extra,
  });

  it('given an order saved without a snapshot while no program can serve > then check writes null quietly so a later return writes "where no program was in use" (known)', async () => {
    const store = FakeBrandPagesStore.working();
    const adapter = new MongoBrandPagesAdapter(
      store.offerModel as never,
      store.brandModel as never,
      store.couponModel as never,
      store.feeRateModel as never,
    );
    const activity = {
      append: jest.fn().mockResolvedValue(undefined),
      onAppended: jest.fn(() => jest.fn()),
    };
    const svc = new ProgramTakeoverService(adapter, activity as never);

    store.insert('brands', [
      {
        _id: SHOPEE,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        program_orders: [
          {
            country: 'TH',
            offer_ids: [APP, CPS, KOL],
            set_by: 'nok.s',
            set_at: SET_AT,
          },
        ],
      },
    ]);
    store.insert('offers', [
      offerDoc(APP, SHOPEE, 'Shopee TH - App', { disabled: true }),
      offerDoc(CPS, SHOPEE, 'Shopee TH - CPS', { disabled: true }),
      offerDoc(KOL, SHOPEE, 'Shopee TH - KOL', { disabled: true }),
    ]);

    await svc.check(String(SHOPEE));

    const afterFirst = store.rows('brands')[0]?.program_orders as Array<{
      in_use_offer_id?: unknown;
    }>;
    expect(afterFirst?.[0]?.in_use_offer_id).toBeNull();
    expect(activity.append).not.toHaveBeenCalled();

    // Now the 2nd program works again: next check sees stored null and writes the line.
    store.reset();
    store.insert('brands', [
      {
        _id: SHOPEE,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        program_orders: [
          {
            country: 'TH',
            offer_ids: [APP, CPS, KOL],
            in_use_offer_id: afterFirst[0].in_use_offer_id,
            set_by: 'nok.s',
            set_at: SET_AT,
          },
        ],
      },
    ]);
    store.insert('offers', [
      offerDoc(APP, SHOPEE, 'Shopee TH - App', { disabled: true }),
      offerDoc(CPS, SHOPEE, 'Shopee TH - CPS', { disabled: false }),
      offerDoc(KOL, SHOPEE, 'Shopee TH - KOL', { disabled: true }),
    ]);

    await svc.check(String(SHOPEE));

    expect(activity.append).toHaveBeenCalledTimes(1);
    expect(activity.append.mock.calls[0][0].summary).toBe(
      'Shopee TH - CPS (2nd) took over in Thailand, where no program was in use',
    );
  });

  it('given an offer event whose metadata names the brand it left while the offer now belongs to another brand > then only the named brand is checked (!ids.size)', async () => {
    const store = FakeBrandPagesStore.working();
    const adapter = new MongoBrandPagesAdapter(
      store.offerModel as never,
      store.brandModel as never,
      store.couponModel as never,
      store.feeRateModel as never,
    );
    const activity = {
      append: jest.fn().mockResolvedValue(undefined),
      onAppended: jest.fn(() => jest.fn()),
    };
    const svc = new ProgramTakeoverService(adapter, activity as never);

    store.insert('brands', [
      {
        _id: SHOPEE,
        brand_name: 'Shopee',
        brand_slug: 'shopee',
        program_orders: [
          {
            country: 'TH',
            offer_ids: [APP, CPS, KOL],
            in_use_offer_id: APP,
            set_by: 'nok.s',
            set_at: SET_AT,
          },
        ],
      },
      {
        _id: LAZADA,
        brand_name: 'Lazada',
        brand_slug: 'lazada',
        program_orders: [
          {
            country: 'TH',
            offer_ids: [LA_INV, LA_AT],
            in_use_offer_id: LA_INV,
            set_by: 'nok.s',
            set_at: SET_AT,
          },
        ],
      },
    ]);
    store.insert('offers', [
      offerDoc(APP, SHOPEE, 'Shopee TH - App', { disabled: true }),
      offerDoc(CPS, SHOPEE, 'Shopee TH - CPS'),
      offerDoc(KOL, SHOPEE, 'Shopee TH - KOL'),
      offerDoc(LA_INV, LAZADA, 'Lazada TH - Involve', { disabled: true }),
      offerDoc(LA_AT, LAZADA, 'Lazada TH - AT'),
    ]);

    svc.heard({
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: String(LA_INV),
      metadata: { brand_id: String(SHOPEE) },
    });
    await svc.idle();

    expect(activity.append).toHaveBeenCalledTimes(1);
    expect(activity.append.mock.calls[0][0].entity_id).toBe(String(SHOPEE));
    const brandsById = new Map(
      store.rows('brands').map((b) => [String(b._id), b]),
    );
    const shopeeOrders = brandsById.get(String(SHOPEE))
      ?.program_orders as Array<{
      in_use_offer_id?: unknown;
    }>;
    const lazadaOrders = brandsById.get(String(LAZADA))
      ?.program_orders as Array<{
      in_use_offer_id?: unknown;
    }>;
    expect(String(shopeeOrders?.[0]?.in_use_offer_id)).toBe(String(CPS));
    expect(String(lazadaOrders?.[0]?.in_use_offer_id)).toBe(String(LA_INV));
  });
});
