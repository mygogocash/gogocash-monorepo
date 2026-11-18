import mongoose, { Types } from 'mongoose';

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
 * #5604 against a REAL Mongo: "Record a use" raises the coupon's
 * quantity_used. The unit spec fakes `couponModel.updateOne`, so only real
 * Mongoose shows that an aggregation-pipeline update without
 * `updatePipeline: true` throws on Mongoose 9, after the redemption row is
 * already saved. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a
 * loopback server, as the other *.mongo.spec.ts suites; runs in its own
 * database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const ACTOR = { adminEmail: 'support@example.test', adminId: 'admin-5604' };

suite('Record a coupon use on a real Mongo (#5604)', () => {
  jest.setTimeout(120_000);

  const database = `coupon_redemption_count_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let couponModel: mongoose.Model<Coupon>;
  let activityModel: mongoose.Model<CouponActivity>;
  let service: CouponInsightsService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    couponModel = connection.model<Coupon>(Coupon.name, CouponSchema);
    activityModel = connection.model<CouponActivity>(
      CouponActivity.name,
      CouponActivitySchema,
    );
    // The unique dedupe_key index is what makes a retry a no-op.
    await activityModel.createIndexes();
    service = new CouponInsightsService(
      new MongoCouponInsightsAdapter(
        couponModel,
        activityModel,
        connection.model<Offer>(Offer.name, OfferSchema),
      ),
    );
  });

  beforeEach(async () => {
    await couponModel.deleteMany({});
    await activityModel.deleteMany({});
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  async function seedCoupon(quantityUsed = 0): Promise<string> {
    const coupon = await couponModel.create({
      end_date: '2026-12-31',
      name: 'Save ten',
      quantity: 10,
      quantity_used: quantityUsed,
      start_date: '2026-11-01',
    });
    return coupon._id.toHexString();
  }

  /**
   * A coupon whose stored count is not a BSON number (legacy data, a raw
   * import). Written through the driver, because Mongoose would cast it.
   */
  async function seedCouponWithRawCount(stored: unknown): Promise<string> {
    const _id = new Types.ObjectId();
    await couponModel.collection.insertOne({
      _id,
      end_date: '2026-12-31',
      name: 'Save ten',
      quantity: 10,
      quantity_used: stored,
      start_date: '2026-11-01',
    });
    return _id.toHexString();
  }

  /** The row a call made while #5604 was live left behind: saved, uncounted. */
  async function seedUncountedRow(
    couponId: string,
    referenceId: string,
  ): Promise<void> {
    await activityModel.create({
      coupon_id: new Types.ObjectId(couponId),
      dedupe_key: `${couponId}:redemption:${referenceId}`,
      event_type: 'redemption',
      occurred_at: new Date('2026-11-05T03:00:00.000Z'),
      reference_id: referenceId,
      recorded_by_admin_id: ACTOR.adminId,
    });
  }

  async function quantityUsed(couponId: string): Promise<number> {
    const row = await couponModel.findById(couponId).lean();
    return row?.quantity_used ?? -1;
  }

  async function redemptionRows(couponId: string): Promise<number> {
    return activityModel.countDocuments({
      coupon_id: new Types.ObjectId(couponId),
      event_type: 'redemption',
    });
  }

  /** What a caller sees and what is stored, in one value for one assertion. */
  async function recordAndRead(couponId: string, referenceId: string) {
    const answer = await service
      .recordRedemption(couponId, { referenceId }, ACTOR)
      .then(
        (value) => ({ value }),
        (error: Error) => ({ error: error.message }),
      );
    return {
      answer,
      quantityUsed: await quantityUsed(couponId),
      redemptionRows: await redemptionRows(couponId),
    };
  }

  it('records the use and raises quantity_used from 0 to 1', async () => {
    const couponId = await seedCoupon(0);

    await expect(recordAndRead(couponId, 'merchant-order-1')).resolves.toEqual({
      answer: { value: { recorded: true } },
      quantityUsed: 1,
      redemptionRows: 1,
    });
  });

  it('a second use with another reference raises quantity_used to 2', async () => {
    const couponId = await seedCoupon(0);

    await service.recordRedemption(
      couponId,
      { referenceId: 'merchant-order-1' },
      ACTOR,
    );
    await expect(
      service.recordRedemption(
        couponId,
        { referenceId: 'merchant-order-2' },
        ACTOR,
      ),
    ).resolves.toEqual({ recorded: true });

    await expect(quantityUsed(couponId)).resolves.toBe(2);
  });

  it('a retry of a use whose row was saved but never counted raises quantity_used exactly once', async () => {
    const couponId = await seedCoupon(0);
    await seedUncountedRow(couponId, 'merchant-order-1');

    await expect(recordAndRead(couponId, 'merchant-order-1')).resolves.toEqual({
      answer: { value: { recorded: false } },
      quantityUsed: 1,
      redemptionRows: 1,
    });

    // A further retry of the same use must not count it again.
    await expect(recordAndRead(couponId, 'merchant-order-1')).resolves.toEqual({
      answer: { value: { recorded: false } },
      quantityUsed: 1,
      redemptionRows: 1,
    });
  });

  it('the next new use on a coupon also counts a row that was saved but never counted', async () => {
    const couponId = await seedCoupon(0);
    await seedUncountedRow(couponId, 'merchant-order-1');

    await expect(
      service.recordRedemption(
        couponId,
        { referenceId: 'merchant-order-2' },
        ACTOR,
      ),
    ).resolves.toEqual({ recorded: true });

    await expect(quantityUsed(couponId)).resolves.toBe(2);
  });

  it('never lowers a stored quantity_used that is above the recorded uses', async () => {
    const couponId = await seedCoupon(5);

    await service.recordRedemption(
      couponId,
      { referenceId: 'merchant-order-1' },
      ACTOR,
    );

    await expect(quantityUsed(couponId)).resolves.toBe(5);
  });

  it('counts uses per coupon, not across coupons', async () => {
    const couponId = await seedCoupon(0);
    const otherCouponId = await seedCoupon(0);
    await seedUncountedRow(otherCouponId, 'merchant-order-9');

    await service.recordRedemption(
      couponId,
      { referenceId: 'merchant-order-1' },
      ACTOR,
    );

    await expect(quantityUsed(couponId)).resolves.toBe(1);
    await expect(quantityUsed(otherCouponId)).resolves.toBe(0);
  });

  // `$max` compares by BSON type, and a string sorts above every number, so
  // without a conversion a stored "3" would win against any count and the
  // counter would never move while customers read it as 3 (#5604 review L1).
  it('a count stored as the string "3" is read as 3, so the fifth use ends at 5', async () => {
    const couponId = await seedCouponWithRawCount('3');
    for (const reference of ['old-1', 'old-2', 'old-3', 'old-4']) {
      await seedUncountedRow(couponId, reference);
    }

    await expect(recordAndRead(couponId, 'merchant-order-5')).resolves.toEqual({
      answer: { value: { recorded: true } },
      quantityUsed: 5,
      redemptionRows: 5,
    });
  });

  it('a string count above the recorded uses is kept, and stored as a number', async () => {
    const couponId = await seedCouponWithRawCount('7');

    await service.recordRedemption(
      couponId,
      { referenceId: 'merchant-order-1' },
      ACTOR,
    );

    await expect(quantityUsed(couponId)).resolves.toBe(7);
  });

  it('a stored count that is not a number at all counts from zero instead of failing', async () => {
    const couponId = await seedCouponWithRawCount('n/a');
    await seedUncountedRow(couponId, 'old-1');

    await expect(recordAndRead(couponId, 'merchant-order-2')).resolves.toEqual({
      answer: { value: { recorded: true } },
      quantityUsed: 2,
      redemptionRows: 2,
    });
  });
});
