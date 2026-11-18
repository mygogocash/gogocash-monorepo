import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import type { CouponInsightsPort } from './coupon-insights.port';
import { CouponInsightsService } from './coupon-insights.service';

/**
 * #6463 Part 14: `CouponInsightsService` on the port alone. The service holds
 * no coupon model, no activity model and no offer model, so a call that skipped
 * its port fails on the missing model, where a bypass that sent the same query
 * and answered the same JSON could not be told apart by any recording.
 *
 * The queries themselves are pinned where they are sent:
 * `coupon-insights.mongo.adapter.spec.ts` (the exact model calls) and the
 * contract (what each method answers).
 */
const COUPON = new Types.ObjectId('64e000000000000000000001');
const couponId = COUPON.toHexString();
const NOW = new Date('2026-11-15T05:00:00.000Z');

type PortStub = { [Method in keyof CouponInsightsPort]: jest.Mock };

function portStub(overrides: Partial<PortStub> = {}): PortStub {
  return {
    couponExists: jest.fn().mockResolvedValue(true),
    findCouponOfferScope: jest.fn().mockResolvedValue({
      _id: couponId,
      offer_id: { _id: 'offer-1', countries_iso: ['TH'] },
    }),
    findCouponForInsights: jest.fn().mockResolvedValue({
      _id: couponId,
      name: 'Save ten',
      offer_id: { _id: 'offer-1', offer_name: 'Shop', countries_iso: ['TH'] },
    }),
    recordEngagementOnce: jest.fn().mockResolvedValue({ recorded: true }),
    recordRedemptionOnce: jest.fn().mockResolvedValue({ recorded: true }),
    countActivities: jest.fn().mockResolvedValue(0),
    listRedemptions: jest.fn().mockResolvedValue([]),
    raiseQuantityUsed: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const serviceOver = (port: PortStub) =>
  new CouponInsightsService(port as unknown as CouponInsightsPort);

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ACTOR = { adminId: 'admin-42', adminEmail: 'operator@gogocash.co' };
const VIEW = { eventId: 'view-page-123456', eventType: 'view' as const };

/** Every port call, in the order the service made them. */
function callsOf(port: PortStub): string[] {
  return Object.entries(port)
    .flatMap(([method, mock]) =>
      mock.mock.invocationCallOrder.map((order) => [order, method] as const),
    )
    .sort(([left], [right]) => left - right)
    .map(([, method]) => method);
}

describe('CouponInsightsService on the port alone (#6463 Part 14)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  describe('recordEngagement', () => {
    it('rejects an id that is not an id before any port call', async () => {
      const port = portStub();

      await expect(
        serviceOver(port).recordEngagement('not-an-object-id', VIEW),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(callsOf(port)).toEqual([]);
    });

    it('stores the view once under the key that holds the coupon, the type and the event id, stamped now', async () => {
      const port = portStub();

      await expect(
        serviceOver(port).recordEngagement(couponId, VIEW),
      ).resolves.toEqual({ recorded: true });

      expect(port.couponExists).toHaveBeenCalledWith(couponId);
      expect(port.recordEngagementOnce).toHaveBeenCalledWith({
        couponId,
        dedupeKey: `${couponId}:view:view-page-123456`,
        eventType: 'view',
        occurredAt: NOW,
      });
      expect(callsOf(port)).toEqual(['couponExists', 'recordEngagementOnce']);
    });

    it('keys a copy under its own type, so a view and a copy with one event id are two facts', async () => {
      const port = portStub();

      await serviceOver(port).recordEngagement(couponId, {
        eventId: VIEW.eventId,
        eventType: 'copy',
      });

      expect(port.recordEngagementOnce.mock.calls[0][0]).toMatchObject({
        dedupeKey: `${couponId}:copy:view-page-123456`,
        eventType: 'copy',
      });
    });

    it('answers what the port answered, recorded false included', async () => {
      const port = portStub({
        recordEngagementOnce: jest.fn().mockResolvedValue({ recorded: false }),
      });

      await expect(
        serviceOver(port).recordEngagement(couponId, VIEW),
      ).resolves.toEqual({ recorded: false });
    });

    it('is 404 for a coupon that is not stored, and writes nothing', async () => {
      const port = portStub({
        couponExists: jest.fn().mockResolvedValue(false),
      });

      await expect(
        serviceOver(port).recordEngagement(couponId, VIEW),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(port.recordEngagementOnce).not.toHaveBeenCalled();
    });

    it('fails when the coupon read fails, and writes nothing', async () => {
      const failure = new Error('mongo down');
      const port = portStub({
        couponExists: jest.fn().mockRejectedValue(failure),
      });

      await expect(
        serviceOver(port).recordEngagement(couponId, VIEW),
      ).rejects.toBe(failure);

      expect(port.recordEngagementOnce).not.toHaveBeenCalled();
    });

    it('fails when the write fails, and never answers recorded false for it', async () => {
      const failure = new Error('mongo down');
      const port = portStub({
        recordEngagementOnce: jest.fn().mockRejectedValue(failure),
      });

      await expect(
        serviceOver(port).recordEngagement(couponId, VIEW),
      ).rejects.toBe(failure);
    });
  });

  describe('recordRedemption', () => {
    const DTO = {
      occurredAt: '2026-11-10T08:30:00.000Z',
      referenceId: 'merchant-order-42',
      userEmail: 'member@example.com',
      userId: 'customer-42',
    };

    it('rejects an id that is not an id before any port call', async () => {
      const port = portStub();

      await expect(
        serviceOver(port).recordRedemption('nope', DTO, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(callsOf(port)).toEqual([]);
    });

    it('for head office reads only that the coupon exists, then stores, counts and raises, in that order', async () => {
      const port = portStub({
        countActivities: jest.fn().mockResolvedValue(3),
      });

      await expect(
        serviceOver(port).recordRedemption(couponId, DTO, ACTOR),
      ).resolves.toEqual({ recorded: true });

      expect(callsOf(port)).toEqual([
        'couponExists',
        'recordRedemptionOnce',
        'countActivities',
        'raiseQuantityUsed',
      ]);
      expect(port.recordRedemptionOnce).toHaveBeenCalledWith({
        couponId,
        dedupeKey: `${couponId}:redemption:merchant-order-42`,
        occurredAt: new Date('2026-11-10T08:30:00.000Z'),
        referenceId: 'merchant-order-42',
        recordedByAdminEmail: 'operator@gogocash.co',
        recordedByAdminId: 'admin-42',
        userEmail: 'member@example.com',
        userId: 'customer-42',
      });
      expect(port.countActivities).toHaveBeenCalledWith(couponId, 'redemption');
      expect(port.raiseQuantityUsed).toHaveBeenCalledWith(couponId, 3);
    });

    it('stamps the redemption now when the call carries no time, and passes no optional field it was not given', async () => {
      const port = portStub();

      await serviceOver(port).recordRedemption(
        couponId,
        { referenceId: 'merchant-order-42' },
        { adminId: 'admin-42' },
      );

      expect(port.recordRedemptionOnce).toHaveBeenCalledWith({
        couponId,
        dedupeKey: `${couponId}:redemption:merchant-order-42`,
        occurredAt: NOW,
        referenceId: 'merchant-order-42',
        recordedByAdminEmail: undefined,
        recordedByAdminId: 'admin-42',
        userEmail: undefined,
        userId: undefined,
      });
    });

    it('still counts and raises when the redemption was stored before (recorded false), and answers false', async () => {
      const port = portStub({
        recordRedemptionOnce: jest.fn().mockResolvedValue({ recorded: false }),
        countActivities: jest.fn().mockResolvedValue(3),
      });

      await expect(
        serviceOver(port).recordRedemption(couponId, DTO, ACTOR),
      ).resolves.toEqual({ recorded: false });

      expect(port.raiseQuantityUsed).toHaveBeenCalledWith(couponId, 3);
    });

    it('raises with the count the port answered, whatever it is', async () => {
      const port = portStub({
        countActivities: jest.fn().mockResolvedValue(11),
      });

      await serviceOver(port).recordRedemption(couponId, DTO, ACTOR);

      expect(port.raiseQuantityUsed).toHaveBeenCalledWith(couponId, 11);
    });

    it('is 404 for a coupon that is not stored, and writes nothing', async () => {
      const port = portStub({
        couponExists: jest.fn().mockResolvedValue(false),
      });

      await expect(
        serviceOver(port).recordRedemption(couponId, DTO, ACTOR),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(callsOf(port)).toEqual(['couponExists']);
    });

    describe('fails each step alone, and nothing after it runs', () => {
      const failure = new Error('mongo down');

      it.each([
        ['couponExists', ['couponExists']],
        ['recordRedemptionOnce', ['couponExists', 'recordRedemptionOnce']],
        [
          'countActivities',
          ['couponExists', 'recordRedemptionOnce', 'countActivities'],
        ],
        [
          'raiseQuantityUsed',
          [
            'couponExists',
            'recordRedemptionOnce',
            'countActivities',
            'raiseQuantityUsed',
          ],
        ],
      ] as const)('%s', async (method, expectedCalls) => {
        const port = portStub({
          [method]: jest.fn().mockRejectedValue(failure),
        });

        await expect(
          serviceOver(port).recordRedemption(couponId, DTO, ACTOR),
        ).rejects.toBe(failure);

        expect(callsOf(port)).toEqual(expectedCalls);
      });
    });

    describe('for a country admin, whose scope reads the coupon with its offer', () => {
      const scoped = (offer: unknown) =>
        portStub({
          findCouponOfferScope: jest
            .fn()
            .mockResolvedValue({ _id: couponId, offer_id: offer }),
        });

      it('reads the coupon with its offer, not the existence read', async () => {
        const port = scoped({ _id: 'o', countries_iso: ['TH'] });

        await serviceOver(port).recordRedemption(
          couponId,
          DTO,
          ACTOR,
          TH_ACCESS,
        );

        expect(port.findCouponOfferScope).toHaveBeenCalledWith(couponId);
        expect(port.couponExists).not.toHaveBeenCalled();
        expect(port.recordRedemptionOnce).toHaveBeenCalledTimes(1);
      });

      it('records for an offer that lists the country, or only the legacy country text', async () => {
        for (const offer of [
          { _id: 'o', countries_iso: ['TH'] },
          { _id: 'o', countries: 'Thailand' },
        ]) {
          const port = scoped(offer);

          await expect(
            serviceOver(port).recordRedemption(couponId, DTO, ACTOR, TH_ACCESS),
          ).resolves.toEqual({ recorded: true });
        }
      });

      it.each([
        ['an offer in another country', { _id: 'o', countries_iso: ['VN'] }],
        ['an offer that lists no country', { _id: 'o' }],
        ['a worldwide offer', { _id: 'o', countries_iso: ['INTERNATIONAL'] }],
        ['an offer that is not stored', null],
        ['no offer at all', undefined],
      ])('is 403 for %s, and writes nothing', async (_label, offer) => {
        const port = scoped(offer);

        await expect(
          serviceOver(port).recordRedemption(couponId, DTO, ACTOR, TH_ACCESS),
        ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);

        expect(port.recordRedemptionOnce).not.toHaveBeenCalled();
        expect(port.raiseQuantityUsed).not.toHaveBeenCalled();
      });

      it('is 403 for an admin assigned no country, whatever the offer lists', async () => {
        const port = scoped({ _id: 'o', countries_iso: ['TH'] });

        await expect(
          serviceOver(port).recordRedemption(couponId, DTO, ACTOR, {
            scope: { kind: 'region', regionIds: ['gone'] },
            countrySet: [],
          } as AdminGeoAccess),
        ).rejects.toBeInstanceOf(ForbiddenException);
      });

      it('is 404 for a coupon that is not stored', async () => {
        const port = portStub({
          findCouponOfferScope: jest.fn().mockResolvedValue(null),
        });

        await expect(
          serviceOver(port).recordRedemption(couponId, DTO, ACTOR, TH_ACCESS),
        ).rejects.toBeInstanceOf(NotFoundException);
      });

      it('takes head office access as the default', async () => {
        const port = portStub();

        await serviceOver(port).recordRedemption(couponId, DTO, ACTOR);
        await serviceOver(port).recordRedemption(
          couponId,
          DTO,
          ACTOR,
          HQ_ACCESS,
        );

        expect(port.findCouponOfferScope).not.toHaveBeenCalled();
        expect(port.couponExists).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('getInsights', () => {
    const coupon = (extra: Record<string, unknown> = {}) => ({
      _id: couponId,
      name: 'Save ten',
      code: 'SAVE10',
      discount: 10,
      quantity_used: 4,
      offer_id: { _id: 'o', offer_name: 'Example Shop', countries_iso: ['TH'] },
      ...extra,
    });
    const counts = (view: number, copy: number, redemption: number) =>
      jest
        .fn()
        .mockImplementation((_id: string, kind: string) =>
          Promise.resolve(
            kind === 'view' ? view : kind === 'copy' ? copy : redemption,
          ),
        );
    const insights = (
      overrides: Partial<PortStub> = {},
      query: { page?: number; limit?: number } = { page: 1, limit: 25 },
      access?: AdminGeoAccess,
    ) => {
      const port = portStub({
        findCouponForInsights: jest.fn().mockResolvedValue(coupon()),
        countActivities: counts(10, 4, 3),
        ...overrides,
      });
      return {
        port,
        run: () =>
          serviceOver(port).getInsights(couponId, query as never, access),
      };
    };

    it('rejects an id that is not an id before any port call', async () => {
      const port = portStub();

      await expect(
        serviceOver(port).getInsights('nope', { page: 1, limit: 25 }),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(callsOf(port)).toEqual([]);
    });

    it('answers the metrics and one page of redemptions', async () => {
      const { run } = insights({
        listRedemptions: jest.fn().mockResolvedValue([
          {
            _id: 'activity-1',
            occurred_at: new Date('2026-07-15T08:30:00.000Z'),
            reference_id: 'merchant-order-42',
            user_email: 'member@example.com',
          },
        ]),
      });

      await expect(run()).resolves.toEqual({
        coupon: {
          code: 'SAVE10',
          discount: 10,
          id: couponId,
          name: 'Save ten',
          offerName: 'Example Shop',
        },
        metrics: {
          codeCopies: 4,
          copyRate: 40,
          detailViews: 10,
          usageAmount: 4,
          usageUnit: 'redemptions',
        },
        redemptions: {
          data: [
            {
              id: 'activity-1',
              referenceId: 'merchant-order-42',
              status: 'redeemed',
              usedAt: '2026-07-15T08:30:00.000Z',
            },
          ],
          limit: 25,
          page: 1,
          total: 3,
          totalPages: 1,
        },
      });
    });

    it('reads the coupon, then the three counts and the page, once each', async () => {
      const { port, run } = insights();

      await run();

      expect(callsOf(port)).toEqual([
        'findCouponForInsights',
        'countActivities',
        'countActivities',
        'countActivities',
        'listRedemptions',
      ]);
      expect(port.countActivities.mock.calls).toEqual([
        [couponId, 'view'],
        [couponId, 'copy'],
        [couponId, 'redemption'],
      ]);
    });

    it.each([
      [{ page: 3, limit: 2 }, 4, 2],
      [{ page: 1, limit: 25 }, 0, 25],
      [{}, 0, 25],
      [{ page: 0, limit: 0 }, 0, 25],
      [{ page: -4, limit: -1 }, 0, 1],
      [{ page: 2, limit: 1000 }, 100, 100],
      [{ page: Number.NaN, limit: Number.NaN }, 0, 25],
    ])('reads the page for %j from %s, %s rows', async (query, skip, limit) => {
      const { port, run } = insights({}, query);

      await run();

      expect(port.listRedemptions).toHaveBeenCalledWith(couponId, {
        skip,
        limit,
      });
    });

    it('is 404 for a coupon that is not stored, and reads no activity', async () => {
      const { port, run } = insights({
        findCouponForInsights: jest.fn().mockResolvedValue(null),
      });

      await expect(run()).rejects.toBeInstanceOf(NotFoundException);

      expect(port.countActivities).not.toHaveBeenCalled();
      expect(port.listRedemptions).not.toHaveBeenCalled();
    });

    it.each([
      [10, 4, 40],
      [3, 1, 33.3],
      [3, 2, 66.7],
      [0, 5, 0],
      [7, 0, 0],
    ])(
      'rounds the copy rate of %s views and %s copies to one decimal: %s',
      async (views, copies, rate) => {
        const { run } = insights({ countActivities: counts(views, copies, 0) });

        expect((await run()).metrics.copyRate).toBe(rate);
      },
    );

    it.each([
      [9, 3, 9],
      [2, 3, 3],
      ['7', 3, 7],
      ['n/a', 3, 3],
      ['n/a', 0, 0],
      [-4, 0, 0],
      [undefined, 2, 2],
      [null, 0, 0],
    ])(
      'takes the larger of a stored count of %j and %s redemptions: %s',
      async (stored, redemptions, usage) => {
        const { run } = insights({
          findCouponForInsights: jest
            .fn()
            .mockResolvedValue(coupon({ quantity_used: stored })),
          countActivities: counts(0, 0, redemptions),
        });

        expect((await run()).metrics.usageAmount).toBe(usage);
      },
    );

    it.each([
      [{ _id: 'o', offer_name: ' Plain ' }, 'Plain'],
      [
        { _id: 'o', offer_name: 'Plain', offer_name_display: ' Shown ' },
        'Shown',
      ],
      [{ _id: 'o', offer_name: 'Plain', offer_name_display: '   ' }, 'Plain'],
      [{ _id: 'o', offer_name_display: '  ' }, ''],
      [{ _id: 'o' }, ''],
      [null, ''],
      [undefined, ''],
    ])('names the offer %j as %j', async (offer, name) => {
      const { run } = insights({
        findCouponForInsights: jest
          .fn()
          .mockResolvedValue(coupon({ offer_id: offer })),
      });

      expect((await run()).coupon.offerName).toBe(name);
    });

    it('fails on an offer whose name is not text, with the message the recorded step pins', async () => {
      const { run } = insights({
        findCouponForInsights: jest
          .fn()
          .mockResolvedValue(
            coupon({ offer_id: { _id: 'o', offer_name: 12345 } }),
          ),
      });

      await expect(run()).rejects.toThrow(
        'offer.offer_name?.trim is not a function',
      );
    });

    it('shows an empty code and a zero discount for a coupon with neither', async () => {
      const { run } = insights({
        findCouponForInsights: jest.fn().mockResolvedValue({
          _id: couponId,
          name: 'Bare',
          offer_id: { _id: 'o', offer_name: 'Shop' },
        }),
      });

      const answer = await run();

      expect(answer.coupon).toMatchObject({ code: '', discount: 0 });
    });

    it('has a total of pages that rounds up, and none for no redemption', async () => {
      expect(
        (
          await insights(
            { countActivities: counts(0, 0, 5) },
            { page: 1, limit: 2 },
          ).run()
        ).redemptions.totalPages,
      ).toBe(3);
      expect(
        (await insights({ countActivities: counts(0, 0, 0) }).run()).redemptions
          .totalPages,
      ).toBe(0);
    });

    describe('for a country admin', () => {
      it.each([
        [
          'an offer that lists the country',
          { _id: 'o', countries_iso: ['TH'] },
        ],
        [
          'an offer that lists only the legacy country text',
          { _id: 'o', countries: 'Thailand' },
        ],
        ['a worldwide offer', { _id: 'o', countries_iso: ['INTERNATIONAL'] }],
      ])('reads the insights of %s', async (_label, offer) => {
        const { run } = insights(
          {
            findCouponForInsights: jest
              .fn()
              .mockResolvedValue(coupon({ offer_id: offer })),
          },
          { page: 1, limit: 25 },
          TH_ACCESS,
        );

        await expect(run()).resolves.toMatchObject({
          coupon: { name: 'Save ten' },
        });
      });

      it.each([
        ['an offer in another country', { _id: 'o', countries_iso: ['VN'] }],
        ['an offer that lists no country', { _id: 'o' }],
        ['an offer that is not stored', null],
        ['no offer at all', undefined],
      ])('is 403 for %s, and reads no activity', async (_label, offer) => {
        const { port, run } = insights(
          {
            findCouponForInsights: jest
              .fn()
              .mockResolvedValue(coupon({ offer_id: offer })),
          },
          { page: 1, limit: 25 },
          TH_ACCESS,
        );

        await expect(run()).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);

        expect(port.countActivities).not.toHaveBeenCalled();
        expect(port.listRedemptions).not.toHaveBeenCalled();
      });
    });

    it('head office reads any coupon, even one whose offer is not stored', async () => {
      const { run } = insights({
        findCouponForInsights: jest
          .fn()
          .mockResolvedValue(coupon({ offer_id: null })),
      });

      await expect(run()).resolves.toMatchObject({
        coupon: { offerName: '' },
      });
    });

    describe('fails each read alone', () => {
      const failure = new Error('mongo down');

      it.each([
        'findCouponForInsights',
        'countActivities',
        'listRedemptions',
      ] as const)('%s', async (method) => {
        const { run } = insights({
          [method]: jest.fn().mockRejectedValue(failure),
        });

        await expect(run()).rejects.toBe(failure);
      });
    });
  });
});
