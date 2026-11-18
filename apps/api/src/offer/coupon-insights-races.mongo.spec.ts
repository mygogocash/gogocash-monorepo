import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoCouponInsightsAdapter } from './coupon-insights.mongo.adapter';
import { CouponInsightsService } from './coupon-insights.service';
import {
  CouponActivity,
  CouponActivitySchema,
} from './schemas/coupon-activity.schema';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 14: the coupon insights writes when two calls overlap, through
 * `CouponInsightsService` and the real adapter on a real replica set
 * (`npm run test:mongo`).
 *
 * The overlap is forced, not hoped for. The service reads that the coupon
 * exists and then writes, and two calls do not reach the write together on
 * their own. A stand-in holds each caller right after its read and lets both go
 * once both are in, so each is past its read before either writes. The test
 * counts the arrivals, so a run that never overlapped fails instead of passing
 * by luck.
 *
 * - One dedupe key, two callers: one row, one answer `recorded: true` and one
 *   `recorded: false`. The server's unique `dedupe_key` index and the upsert
 *   make the second call a match and not a second row, and the answer is the
 *   server's own count of what the upsert inserted.
 * - One reference, two redemptions: one row, and a `quantity_used` that is the
 *   larger of its stored count and the one row, never the sum and never the
 *   smaller. With a stored 7 it must stay 7: a write that set the count from the
 *   rows alone would lower it to 1.
 * - Two references, the first call's count stale when it raises: the first
 *   caller is held after it counted 1 until the second call has stored its row,
 *   counted 2 and raised the coupon to 2. When the first call then raises with
 *   its 1, `$max` keeps the 2. This is the only interleaving in which a count
 *   can fall, and the hold makes it certain.
 *
 * The same-key tests run `RACE_PAIRS` pairs (default 10), each on its own key
 * and its own barrier, and `RACE_DELAY_MS` (default 0) waits that long after
 * both callers are in before it lets them go.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const positive = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && value !== undefined
    ? parsed
    : fallback;
};
const PAIRS = Math.max(1, positive(process.env.RACE_PAIRS, 10));
const DELAY_MS = positive(process.env.RACE_DELAY_MS, 0);

const ACTOR = { adminEmail: 'operator@example.test', adminId: 'admin-race' };

type Method = 'couponExists' | 'countActivities';

/** How long a held caller waits for the others before the test fails. */
const HOLD_MS = 10_000;

/**
 * Waits for the gate, and fails, instead of hanging until the test's timeout,
 * when the other caller never comes (it failed before its read, say).
 */
const waitFor = (gate: Promise<void>, what: string) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} did not arrive within ${HOLD_MS} ms`)),
      HOLD_MS,
    );
    void gate.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });

describeLocalMongo('coupon insights races (#6463 Part 14)', () => {
  jest.setTimeout(240_000);
  const database = `coupon_insights_races_6463_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let coupons: Model<Coupon>;
  let activities: Model<CouponActivity>;
  let adapter: MongoCouponInsightsAdapter;
  let service: CouponInsightsService;
  let couponId: string;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    coupons = connection.model(Coupon.name, CouponSchema);
    activities = connection.model(CouponActivity.name, CouponActivitySchema);
    const offers = connection.model(Offer.name, OfferSchema);
    for (const model of [coupons, activities, offers]) {
      await model.createCollection();
    }
    // The unique dedupe_key index is the server's own, as in production.
    await activities.createIndexes();
    adapter = new MongoCouponInsightsAdapter(coupons, activities, offers);
    service = new CouponInsightsService(adapter);
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  beforeEach(async () => {
    await Promise.all([coupons.deleteMany({}), activities.deleteMany({})]);
  });

  afterEach(() => jest.restoreAllMocks());

  /** A coupon with the stored count, which the test reads back as `quantityUsed`. */
  async function seedCoupon(quantityUsed: number): Promise<string> {
    const _id = new Types.ObjectId();
    await coupons.collection.insertOne({
      _id,
      name: 'Race coupon',
      end_date: '2026-12-31',
      start_date: '2026-11-01',
      quantity: 100,
      quantity_used: quantityUsed,
    });
    return _id.toHexString();
  }
  const quantityUsed = async (id: string) =>
    (await coupons.collection.findOne({ _id: new Types.ObjectId(id) }))
      ?.quantity_used;
  const rowsOf = (id: string) =>
    activities.collection.find({ coupon_id: new Types.ObjectId(id) }).toArray();

  /**
   * Holds each caller right after `method` of the adapter has answered, until
   * `parties` have arrived, then lets them all go (after `DELAY_MS`).
   * `arrived()` is how many reached the barrier.
   */
  function holdAfter(method: Method, parties: number) {
    let arrived = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const original = adapter[method].bind(adapter) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    jest.spyOn(adapter, method).mockImplementation((async (
      ...args: unknown[]
    ) => {
      const answer = await original(...args);
      arrived += 1;
      if (arrived >= parties) {
        if (DELAY_MS > 0) setTimeout(release, DELAY_MS);
        else release();
      }
      await waitFor(gate, 'the other caller');
      return answer;
    }) as never);
    return {
      arrived: () => arrived,
      restore: () => jest.restoreAllMocks(),
    };
  }

  describe('recordEngagement', () => {
    it('two calls with one dedupe key, both past their coupon read before either writes, leave one row: one answers recorded true and the other recorded false', async () => {
      couponId = await seedCoupon(0);
      for (let pair = 0; pair < PAIRS; pair++) {
        const barrier = holdAfter('couponExists', 2);
        const dto = {
          eventType: 'view' as const,
          eventId: `race-view-${pair}`,
        };

        const answers = await Promise.all([
          service.recordEngagement(couponId, dto),
          service.recordEngagement(couponId, dto),
        ]);
        barrier.restore();

        expect(barrier.arrived()).toBe(2);
        expect(answers.map((answer) => answer.recorded).sort()).toEqual([
          false,
          true,
        ]);
        const key = `${couponId}:view:race-view-${pair}`;
        expect(
          (await rowsOf(couponId)).filter((row) => row.dedupe_key === key),
        ).toHaveLength(1);
      }
    });

    it('a view and a copy with one event id at once store one row each: the type is part of the key', async () => {
      couponId = await seedCoupon(0);
      const barrier = holdAfter('couponExists', 2);

      const answers = await Promise.all([
        service.recordEngagement(couponId, {
          eventType: 'view',
          eventId: 'shared-event-id',
        }),
        service.recordEngagement(couponId, {
          eventType: 'copy',
          eventId: 'shared-event-id',
        }),
      ]);
      barrier.restore();

      expect(barrier.arrived()).toBe(2);
      expect(answers).toEqual([{ recorded: true }, { recorded: true }]);
      expect(await rowsOf(couponId)).toHaveLength(2);
    });
  });

  describe('recordRedemption', () => {
    it.each([
      [0, 1],
      [7, 7],
    ])(
      'two calls with one reference, both past their coupon read before either writes, leave one row and a quantity_used of %s -> %s: the larger of the stored count and the one row',
      async (stored, expected) => {
        for (let pair = 0; pair < PAIRS; pair++) {
          couponId = await seedCoupon(stored);
          await activities.deleteMany({});
          const barrier = holdAfter('couponExists', 2);
          const dto = { referenceId: `race-order-${pair}` };

          const answers = await Promise.all([
            service.recordRedemption(couponId, dto, ACTOR),
            service.recordRedemption(couponId, dto, ACTOR),
          ]);
          barrier.restore();

          expect(barrier.arrived()).toBe(2);
          expect(answers.map((answer) => answer.recorded).sort()).toEqual([
            false,
            true,
          ]);
          expect(await rowsOf(couponId)).toHaveLength(1);
          expect(await quantityUsed(couponId)).toBe(expected);
        }
      },
    );

    it('a redemption whose count is stale when it raises quantity_used cannot lower it: the second use ends at 2 and the first use, raising with its 1, leaves it there', async () => {
      for (let pair = 0; pair < PAIRS; pair++) {
        couponId = await seedCoupon(0);
        await activities.deleteMany({});
        // Hold the FIRST call only, right after it counted its own row.
        let counts = 0;
        let markCounted: (count: number) => void = () => undefined;
        const counted = new Promise<number>((resolve) => {
          markCounted = resolve;
        });
        let letFirstGo: () => void = () => undefined;
        const firstMayGo = new Promise<void>((resolve) => {
          letFirstGo = resolve;
        });
        const original = adapter.countActivities.bind(adapter);
        jest
          .spyOn(adapter, 'countActivities')
          .mockImplementation(async (id, kind) => {
            const count = await original(id, kind);
            counts += 1;
            if (counts === 1) {
              markCounted(count);
              await firstMayGo;
            }
            return count;
          });

        const first = service.recordRedemption(
          couponId,
          { referenceId: `stale-first-${pair}` },
          ACTOR,
        );
        // A first call that fails before it counts must fail the test now, not
        // after the test's timeout.
        const endedEarly = first.then(() => {
          throw new Error('the first call ended before the hold released it');
        });
        endedEarly.catch(() => undefined);
        // The first call has stored its row and counted it: 1, and no more.
        expect(await Promise.race([counted, endedEarly])).toBe(1);
        const second = await service.recordRedemption(
          couponId,
          { referenceId: `stale-second-${pair}` },
          ACTOR,
        );
        expect(second).toEqual({ recorded: true });
        expect(await quantityUsed(couponId)).toBe(2);

        letFirstGo();
        await expect(first).resolves.toEqual({ recorded: true });

        // The first call raised with the 1 it counted, and the count stayed 2.
        expect(await quantityUsed(couponId)).toBe(2);
        expect(await rowsOf(couponId)).toHaveLength(2);
        jest.restoreAllMocks();
      }
    });
  });
});
