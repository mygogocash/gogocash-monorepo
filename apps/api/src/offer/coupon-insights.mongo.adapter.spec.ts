import { Types } from 'mongoose';

import { MongoCouponInsightsAdapter } from './coupon-insights.mongo.adapter';

/**
 * #6463 Part 14: `MongoCouponInsightsAdapter` over model stand-ins, so CI sees
 * the exact calls the adapter sends (the real-MongoDB specs skip in CI). The
 * expectations are the ones `coupon-insights.service.spec.ts` held on the
 * models before the move, plus the calls that used to be hidden inside
 * `populate`.
 *
 * Each stand-in has only the chain methods the adapter calls, in the order it
 * calls them, so a `populate`, a `hint` or a `maxTimeMS` that is added fails as
 * a missing method, and a chain call that is dropped or reordered fails the
 * recorded order.
 */
const COUPON = new Types.ObjectId('64e000000000000000000001');
const OFFER = new Types.ObjectId('64e000000000000000000011');
const OTHER_OFFER = new Types.ObjectId('64e000000000000000000012');
const couponId = COUPON.toHexString();

/** What each query of the stand-ins was asked, in order. */
let chain: string[] = [];

/** A query with exactly the chain methods the adapter uses. */
function query(result: unknown, methods: readonly string[]) {
  const q: Record<string, unknown> = {
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(result).then(onFulfilled, onRejected),
  };
  for (const method of methods) {
    q[method] = (...args: unknown[]) => {
      chain.push(`${method}${args.length ? `:${JSON.stringify(args)}` : ''}`);
      return q;
    };
  }
  return q;
}

/**
 * The exact update the adapter must send (#5604). CI skips the real-Mongo
 * specs, so this is what catches a change to its arithmetic in CI: the floor
 * (`$max` with the count), the conversion of a stored count that is not a BSON
 * number, and the stage list. It is written out here, not built by the code
 * under test.
 */
function reconcileStage(atLeast: number) {
  return [
    {
      $set: {
        quantity_used: {
          $max: [
            {
              $convert: {
                input: '$quantity_used',
                to: 'double',
                onError: 0,
                onNull: 0,
              },
            },
            atLeast,
          ],
        },
      },
    },
  ];
}

describe('MongoCouponInsightsAdapter over model stand-ins (#6463 Part 14)', () => {
  const couponModel = {
    exists: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
  };
  const activityModel = {
    countDocuments: jest.fn(),
    find: jest.fn(),
    updateOne: jest.fn(),
  };
  const offerModel = { find: jest.fn() };
  let adapter: MongoCouponInsightsAdapter;

  beforeEach(() => {
    jest.resetAllMocks();
    chain = [];
    adapter = new MongoCouponInsightsAdapter(
      couponModel as never,
      activityModel as never,
      offerModel as never,
    );
  });

  describe('raiseQuantityUsed', () => {
    it('sends exactly this update pipeline, and the updatePipeline option Mongoose 9 needs (#5604)', async () => {
      couponModel.updateOne.mockResolvedValue({ modifiedCount: 1 });

      await adapter.raiseQuantityUsed(couponId, 3);

      expect(couponModel.updateOne.mock.calls).toStrictEqual([
        [{ _id: COUPON }, reconcileStage(3), { updatePipeline: true }],
      ]);
    });

    it('sends the count it was given as the floor, not a constant', async () => {
      couponModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

      await adapter.raiseQuantityUsed(couponId, 11);

      expect(couponModel.updateOne.mock.calls[0][1]).toStrictEqual(
        reconcileStage(11),
      );
    });

    it('sends one call and no other model call', async () => {
      couponModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

      await adapter.raiseQuantityUsed(couponId, 1);

      expect(couponModel.updateOne).toHaveBeenCalledTimes(1);
      expect(activityModel.updateOne).not.toHaveBeenCalled();
      expect(activityModel.countDocuments).not.toHaveBeenCalled();
    });

    it('lets a store failure through', async () => {
      const failure = new Error('mongo down');
      couponModel.updateOne.mockRejectedValue(failure);

      await expect(adapter.raiseQuantityUsed(couponId, 1)).rejects.toBe(
        failure,
      );
    });
  });

  describe.each([
    [
      'recordEngagementOnce',
      () =>
        adapter.recordEngagementOnce({
          couponId,
          dedupeKey: `${couponId}:view:view-page-123456`,
          eventType: 'view',
          occurredAt: new Date('2026-11-15T05:00:00.000Z'),
        }),
      ['coupon_id', 'dedupe_key', 'event_type', 'occurred_at'],
    ],
    [
      'recordRedemptionOnce',
      () =>
        adapter.recordRedemptionOnce({
          couponId,
          dedupeKey: `${couponId}:redemption:merchant-order-42`,
          occurredAt: new Date('2026-11-10T08:30:00.000Z'),
          referenceId: 'merchant-order-42',
          recordedByAdminEmail: 'operator@gogocash.co',
          recordedByAdminId: 'admin-42',
          userEmail: 'member@example.com',
          userId: 'customer-42',
        }),
      [
        'coupon_id',
        'dedupe_key',
        'event_type',
        'occurred_at',
        'reference_id',
        'recorded_by_admin_email',
        'recorded_by_admin_id',
        'user_email',
        'user_id',
      ],
    ],
  ] as const)('%s', (_name, record, keys) => {
    it('upserts on the dedupe key alone, with the fields in this order under $setOnInsert and no other operator', async () => {
      activityModel.updateOne.mockResolvedValue({ upsertedCount: 1 });

      await record();

      const [filter, update, options] = activityModel.updateOne.mock.calls[0];
      expect(Object.keys(filter)).toEqual(['dedupe_key']);
      expect(Object.keys(update)).toEqual(['$setOnInsert']);
      expect(Object.keys(update.$setOnInsert)).toEqual(keys);
      expect(update.$setOnInsert.coupon_id).toEqual(COUPON);
      expect(update.$setOnInsert.dedupe_key).toBe(filter.dedupe_key);
      expect(options).toStrictEqual({ upsert: true });
    });

    it('answers recorded true when the upsert inserted a row', async () => {
      activityModel.updateOne.mockResolvedValue({ upsertedCount: 1 });

      await expect(record()).resolves.toEqual({ recorded: true });
    });

    it.each([0, undefined, 2])(
      'answers recorded false when the upsert inserted %s rows',
      async (upsertedCount) => {
        activityModel.updateOne.mockResolvedValue({ upsertedCount });

        await expect(record()).resolves.toEqual({ recorded: false });
      },
    );

    it('answers recorded false for a write the store refuses with the code 11000', async () => {
      activityModel.updateOne.mockRejectedValue({ code: 11000 });

      await expect(record()).resolves.toEqual({ recorded: false });
    });

    it.each([
      ['the code 11001', { code: 11001 }],
      ['the code as text', { code: '11000' }],
      ['no code', new Error('mongo down')],
      ['null', null],
      ['text', 'E11000'],
    ])(
      'rethrows a refusal with %s, the same error',
      async (_label, failure) => {
        activityModel.updateOne.mockRejectedValue(failure);

        await expect(record()).rejects.toBe(failure);
      },
    );

    it('sends one write and nothing else', async () => {
      activityModel.updateOne.mockResolvedValue({ upsertedCount: 1 });

      await record();

      expect(activityModel.updateOne).toHaveBeenCalledTimes(1);
      expect(couponModel.updateOne).not.toHaveBeenCalled();
    });
  });

  it('leaves a field the redemption was not given out of the write', async () => {
    activityModel.updateOne.mockResolvedValue({ upsertedCount: 1 });

    await adapter.recordRedemptionOnce({
      couponId,
      dedupeKey: `${couponId}:redemption:merchant-order-42`,
      occurredAt: new Date('2026-11-10T08:30:00.000Z'),
      referenceId: 'merchant-order-42',
      recordedByAdminId: 'admin-42',
    });

    const written = activityModel.updateOne.mock.calls[0][1].$setOnInsert;
    expect(written.recorded_by_admin_email).toBeUndefined();
    expect(written.user_email).toBeUndefined();
    expect(written.user_id).toBeUndefined();
  });

  describe('couponExists', () => {
    it('asks exists for the id alone, and answers true for a row and false for none', async () => {
      couponModel.exists
        .mockResolvedValueOnce({ _id: COUPON })
        .mockResolvedValueOnce(null);

      await expect(adapter.couponExists(couponId)).resolves.toBe(true);
      await expect(adapter.couponExists(couponId)).resolves.toBe(false);

      expect(couponModel.exists.mock.calls).toStrictEqual([
        [{ _id: COUPON }],
        [{ _id: COUPON }],
      ]);
    });
  });

  describe('the two coupon reads', () => {
    const OFFER_ROW = {
      _id: OFFER,
      offer_name: 'Shop',
      offer_name_display: 'Shop shown',
      countries_iso: ['TH'],
      countries: 'Thailand',
    };

    it('findCouponForInsights reads the coupon with five fields, then its offer with four, both lean', async () => {
      couponModel.findById.mockReturnValue(
        query({ _id: COUPON, name: 'Save ten', offer_id: OFFER }, [
          'select',
          'lean',
        ]),
      );
      offerModel.find.mockReturnValue(query([OFFER_ROW], ['select', 'lean']));

      const row = await adapter.findCouponForInsights(couponId);

      expect(couponModel.findById.mock.calls).toStrictEqual([[COUPON]]);
      expect(offerModel.find.mock.calls).toStrictEqual([
        [{ _id: { $in: [OFFER] } }],
      ]);
      expect(chain).toEqual([
        'select:["name code discount quantity_used offer_id"]',
        'lean',
        'select:["offer_name offer_name_display countries_iso countries"]',
        'lean',
      ]);
      expect(row).toEqual({
        _id: couponId,
        name: 'Save ten',
        offer_id: {
          _id: OFFER.toHexString(),
          offer_name: 'Shop',
          offer_name_display: 'Shop shown',
          countries_iso: ['TH'],
          countries: 'Thailand',
        },
      });
    });

    it('findCouponOfferScope reads the coupon with one field, then its offer with two, both lean', async () => {
      couponModel.findById.mockReturnValue(
        query({ _id: COUPON, offer_id: OFFER }, ['select', 'lean']),
      );
      offerModel.find.mockReturnValue(
        query([{ _id: OFFER, countries_iso: ['TH'] }], ['select', 'lean']),
      );

      const row = await adapter.findCouponOfferScope(couponId);

      expect(couponModel.findById.mock.calls).toStrictEqual([[COUPON]]);
      expect(offerModel.find.mock.calls).toStrictEqual([
        [{ _id: { $in: [OFFER] } }],
      ]);
      expect(chain).toEqual([
        'select:["offer_id"]',
        'lean',
        'select:["countries_iso countries"]',
        'lean',
      ]);
      expect(row).toEqual({
        _id: couponId,
        offer_id: { _id: OFFER.toHexString(), countries_iso: ['TH'] },
      });
    });

    it('answers null and reads no offer for a coupon that is not stored', async () => {
      couponModel.findById.mockReturnValue(query(null, ['select', 'lean']));

      await expect(adapter.findCouponForInsights(couponId)).resolves.toBeNull();
      await expect(adapter.findCouponOfferScope(couponId)).resolves.toBeNull();

      expect(offerModel.find).not.toHaveBeenCalled();
    });

    it.each([
      ['no offer id', { _id: COUPON }, undefined],
      ['a null offer id', { _id: COUPON, offer_id: null }, null],
    ])(
      'reads no offer for a coupon that stores %s',
      async (_label, stored, expected) => {
        couponModel.findById.mockReturnValue(query(stored, ['select', 'lean']));

        const row = await adapter.findCouponOfferScope(couponId);

        expect(offerModel.find).not.toHaveBeenCalled();
        expect(row?.offer_id).toBe(expected);
        expect('offer_id' in (row as object)).toBe(expected === null);
      },
    );

    it('joins null when the offer is not stored, and keeps the key where the id was', async () => {
      couponModel.findById.mockReturnValue(
        query({ _id: COUPON, offer_id: OTHER_OFFER, name: 'x' }, [
          'select',
          'lean',
        ]),
      );
      offerModel.find.mockReturnValue(query([], ['select', 'lean']));

      const row = await adapter.findCouponForInsights(couponId);

      expect(row).toEqual({ _id: couponId, offer_id: null, name: 'x' });
      expect(Object.keys(row as object)).toEqual(['_id', 'offer_id', 'name']);
    });

    it('sends the stored offer id as it is stored, text included', async () => {
      couponModel.findById.mockReturnValue(
        query({ _id: COUPON, offer_id: OFFER.toHexString() }, [
          'select',
          'lean',
        ]),
      );
      offerModel.find.mockReturnValue(query([OFFER_ROW], ['select', 'lean']));

      await adapter.findCouponForInsights(couponId);

      expect(offerModel.find.mock.calls[0][0]).toStrictEqual({
        _id: { $in: [OFFER.toHexString()] },
      });
    });

    it('lets a failure of either read through, and never answers null for it', async () => {
      const failure = new Error('mongo down');
      couponModel.findById.mockImplementation(() => {
        throw failure;
      });
      await expect(adapter.findCouponForInsights(couponId)).rejects.toBe(
        failure,
      );

      couponModel.findById.mockReturnValue(
        query({ _id: COUPON, offer_id: OFFER }, ['select', 'lean']),
      );
      offerModel.find.mockImplementation(() => {
        throw failure;
      });
      await expect(adapter.findCouponOfferScope(couponId)).rejects.toBe(
        failure,
      );
    });
  });

  describe('the activity reads', () => {
    it('countActivities counts the coupon and the kind, in that key order', async () => {
      activityModel.countDocuments.mockResolvedValue(4);

      await expect(adapter.countActivities(couponId, 'copy')).resolves.toBe(4);

      expect(activityModel.countDocuments.mock.calls).toStrictEqual([
        [{ coupon_id: COUPON, event_type: 'copy' }],
      ]);
      expect(
        Object.keys(activityModel.countDocuments.mock.calls[0][0]),
      ).toEqual(['coupon_id', 'event_type']);
    });

    it('listRedemptions sorts newest first then by the higher id, skips, limits and reads lean, in that order', async () => {
      const rows = [
        {
          _id: new Types.ObjectId('64e000000000000000000021'),
          coupon_id: COUPON,
          occurred_at: new Date('2026-11-10T08:30:00.000Z'),
        },
      ];
      activityModel.find.mockReturnValue(
        query(rows, ['sort', 'skip', 'limit', 'lean']),
      );

      const answer = await adapter.listRedemptions(couponId, {
        skip: 50,
        limit: 25,
      });

      expect(activityModel.find.mock.calls).toStrictEqual([
        [{ coupon_id: COUPON, event_type: 'redemption' }],
      ]);
      expect(chain).toEqual([
        'sort:[{"occurred_at":-1,"_id":-1}]',
        'skip:[50]',
        'limit:[25]',
        'lean',
      ]);
      expect(answer).toEqual([
        {
          _id: '64e000000000000000000021',
          coupon_id: couponId,
          occurred_at: new Date('2026-11-10T08:30:00.000Z'),
        },
      ]);
    });
  });
});
