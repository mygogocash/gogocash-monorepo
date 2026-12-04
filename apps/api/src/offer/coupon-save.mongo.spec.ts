import mongoose from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { OfferService } from './offer.service';
import { Coupon, CouponSchema } from './schemas/coupon.schema';

/**
 * #3960 against a REAL replica set: a brand coupon create, edit or delete and
 * its Platform activity event commit together or not at all. The unit spec
 * fakes the transaction, so only this suite shows that a lost event rolls the
 * save back. Skipped unless QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback
 * replica set, as the other *.mongo.spec.ts suites; runs in its own database,
 * dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const ACTOR = {
  id: '65f0c0ffee1234567890abce',
  label: 'ops',
  role: 'superadmin',
};
const ARCHIVER = { adminId: ACTOR.id, adminEmail: 'ops@gogocash.co' };
const OFFER_ID = '65f0c0ffee1234567890abcf';

/** OfferService built positionally, with the coupon collection only. */
function offerServiceOver(
  couponModel: mongoose.Model<Coupon>,
  activity: AdminActivityService,
) {
  const service = new OfferService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    couponModel as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  // Property-injected in Nest (offer.service.ts), so set them the same way:
  // the coupon write port over the coupon model (no offer is read here), and
  // the transaction port on the coupon model's connection (#6463 Part 15).
  Object.assign(service, {
    adminActivity: activity,
    couponWrites: new MongoOfferCouponWriteAdapter(couponModel, {} as never),
    transactions: new MongoTransactionAdapter(couponModel.db),
  });
  return service;
}

suite('Brand coupon saves on a real replica set (#3960)', () => {
  jest.setTimeout(120_000);

  const database = `brand_coupon_save_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let couponModel: mongoose.Model<Coupon>;
  let activityModel: mongoose.Model<AdminActivityEvent>;
  let service: OfferService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    const hello = await connection.db.admin().command({ hello: 1 });
    if (!hello.setName) {
      await connection.close();
      throw new Error(
        'The brand coupon save real-Mongo suite needs a loopback replica ' +
          'set (transactions); set QA_LOCAL_MONGO_URI to e.g. ' +
          'mongodb://127.0.0.1:27018/?replicaSet=rs0',
      );
    }
    couponModel = connection.model<Coupon>(Coupon.name, CouponSchema);
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    // Both collections exist before the first transaction writes to them.
    await couponModel.createCollection();
    await activityModel.createCollection();
    service = offerServiceOver(
      couponModel,
      new AdminActivityService(new MongoAdminActivityAdapter(activityModel)),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** The next activity insert fails, as a lost audit write would. */
  function loseTheNextEvent() {
    jest
      .spyOn(activityModel, 'create')
      .mockRejectedValueOnce(new Error('activity insert failed') as never);
  }

  function eventsFor(action: string, entityId: string) {
    return activityModel.find({ action, entity_id: entityId }).lean().exec();
  }

  function couponBody(name: string, discount: string) {
    return {
      name,
      code: name,
      offer_id: OFFER_ID,
      discount,
      start_date: '2026-11-01',
      end_date: '2026-11-30',
    };
  }

  /**
   * A coupon saved through the create path, so an edit diffs one field. It is
   * a plain row since #6463 Part 15, with no `id` virtual: read `_id`.
   */
  function seedCoupon(name: string, discount: number) {
    return service.updateCoupon(
      couponBody(name, String(discount)) as never,
      undefined,
      ACTOR,
    );
  }

  it('creates a coupon with one brand_coupon.created row', async () => {
    const created = await service.updateCoupon(
      couponBody('TENOFF', '10') as never,
      undefined,
      ACTOR,
    );
    const id = String(created._id);

    await expect(couponModel.findById(id).lean().exec()).resolves.toMatchObject(
      { name: 'TENOFF', discount: 10 },
    );
    const events = await eventsFor('brand_coupon.created', id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_id: ACTOR.id,
      entity_type: 'brand_coupon',
    });
  });

  it('keeps no coupon when its created event is lost', async () => {
    loseTheNextEvent();

    await expect(
      service.updateCoupon(
        couponBody('LOSTOFF', '10') as never,
        undefined,
        ACTOR,
      ),
    ).rejects.toThrow('activity insert failed');

    await expect(
      couponModel.countDocuments({ name: 'LOSTOFF' }).exec(),
    ).resolves.toBe(0);
  });

  it('keeps the old discount when the edit event is lost, and records the discount before and after when it is not', async () => {
    const coupon = await seedCoupon('EDITOFF', 10);
    const edit = { ...couponBody('EDITOFF', '15'), id: String(coupon._id) };
    loseTheNextEvent();

    await expect(
      service.updateCoupon(edit as never, undefined, ACTOR),
    ).rejects.toThrow('activity insert failed');
    await expect(
      couponModel.findById(coupon._id).lean().exec(),
    ).resolves.toMatchObject({ discount: 10 });
    await expect(
      eventsFor('brand_coupon.updated', String(coupon._id)),
    ).resolves.toHaveLength(0);

    await service.updateCoupon(edit as never, undefined, ACTOR);
    await expect(
      couponModel.findById(coupon._id).lean().exec(),
    ).resolves.toMatchObject({ discount: 15 });
    const events = await eventsFor('brand_coupon.updated', String(coupon._id));
    expect(events).toHaveLength(1);
    expect(events[0].metadata).toEqual({
      changes: [{ field: 'discount', from: 10, to: 15 }],
    });
  });

  it('keeps the coupon live when the delete event is lost, and deletes it with one row when it is not', async () => {
    const coupon = await seedCoupon('SPAREOFF', 5);
    loseTheNextEvent();

    await expect(
      service.archiveCoupon(String(coupon._id), ARCHIVER),
    ).rejects.toThrow('activity insert failed');
    const kept = await couponModel.findById(coupon._id).lean().exec();
    expect(kept?.archived_at).toBeUndefined();
    expect(kept?.disabled).toBe(false);

    await expect(
      service.archiveCoupon(String(coupon._id), ARCHIVER),
    ).resolves.toEqual({
      alreadyArchived: false,
      archived: true,
      id: String(coupon._id),
      message: 'Coupon deleted successfully.',
    });
    const archived = await couponModel.findById(coupon._id).lean().exec();
    expect(archived?.archived_at).toBeInstanceOf(Date);
    expect(archived?.disabled).toBe(true);
    await expect(
      eventsFor('brand_coupon.archived', String(coupon._id)),
    ).resolves.toHaveLength(1);
  });
});
