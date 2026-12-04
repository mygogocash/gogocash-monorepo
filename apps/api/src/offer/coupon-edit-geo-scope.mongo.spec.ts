import { ForbiddenException } from '@nestjs/common';
import mongoose from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { OfferService } from './offer.service';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #5603 against a REAL replica set: a brand coupon edit checks the admin's
 * countries against the offer the coupon belongs to now, as well as the offer
 * the request names, and reads that offer in the save's transaction. Before
 * the fix a Thailand admin could send a Vietnam coupon's id with one of their
 * own Thai offers: the check passed on the Thai offer and the Vietnam coupon
 * was moved onto it and rewritten, or switched off. Skipped unless
 * QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback replica set, as the other
 * *.mongo.spec.ts suites; runs in its own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const HQ_ACTOR = { id: '65f0c0ffee1234567890abce', label: 'hq-ops' };
const TH_ACTOR = { id: '65f0c0ffee1234567890abc1', label: 'th-ops' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
/** A region admin whose region covers Thailand and Malaysia, not Vietnam. */
const REGION_ACTOR = { id: '65f0c0ffee1234567890abc2', label: 'sea-west-ops' };
const REGION_ACCESS: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea-west'] },
  countrySet: ['TH', 'MY'],
};

const TH_OFFER = new mongoose.Types.ObjectId('65f0c0ffee1234567890ab01');
const TH_OFFER_2 = new mongoose.Types.ObjectId('65f0c0ffee1234567890ab02');
const VN_OFFER = new mongoose.Types.ObjectId('65f0c0ffee1234567890ab03');
const MY_OFFER = new mongoose.Types.ObjectId('65f0c0ffee1234567890ab06');
/** Names no offer: a coupon left behind by a deleted brand. */
const GONE_OFFER = new mongoose.Types.ObjectId('65f0c0ffee1234567890ab04');

suite('Brand coupon edit country scope on a real replica set (#5603)', () => {
  jest.setTimeout(120_000);

  const database = `brand_coupon_geo_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let couponModel: mongoose.Model<Coupon>;
  let offerModel: mongoose.Model<Offer>;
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
        'The brand coupon country-scope real-Mongo suite needs a loopback ' +
          'replica set (transactions); set QA_LOCAL_MONGO_URI to e.g. ' +
          'mongodb://127.0.0.1:27018/?replicaSet=rs0',
      );
    }
    couponModel = connection.model<Coupon>(Coupon.name, CouponSchema);
    offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    activityModel = connection.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    // Every collection exists before the first transaction writes to it.
    await couponModel.createCollection();
    await offerModel.createCollection();
    await activityModel.createCollection();
    await offerModel.collection.insertMany([
      { _id: TH_OFFER, countries_iso: ['TH'], countries: 'Thailand' },
      { _id: TH_OFFER_2, countries_iso: ['TH'], countries: 'Thailand' },
      { _id: VN_OFFER, countries_iso: ['VN'], countries: 'Vietnam' },
      { _id: MY_OFFER, countries_iso: ['MY'], countries: 'Malaysia' },
    ]);

    // OfferService built positionally: offers first, coupons sixth.
    const positional = Array.from({ length: 23 }, () => ({}) as never);
    positional[0] = offerModel as never;
    positional[5] = couponModel as never;
    service = new (
      OfferService as unknown as new (...args: never[]) => OfferService
    )(...positional);
    // Property-injected in Nest (offer.service.ts), so set them the same way:
    // the coupon write port over the two models, and the transaction port on
    // their connection (#6463 Part 15).
    Object.assign(service, {
      adminActivity: new AdminActivityService(
        new MongoAdminActivityAdapter(activityModel),
      ),
      couponWrites: new MongoOfferCouponWriteAdapter(couponModel, offerModel),
      transactions: new MongoTransactionAdapter(connection),
    });
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function couponBody(
    name: string,
    offerId: mongoose.Types.ObjectId,
    discount: string,
  ) {
    return {
      name,
      code: name,
      offer_id: offerId.toHexString(),
      discount,
      start_date: '2026-11-01',
      end_date: '2026-11-30',
    };
  }

  /** A coupon head office creates, so the edit under test is the only edit. */
  async function seedCoupon(
    name: string,
    offerId: mongoose.Types.ObjectId,
    discount: number,
  ): Promise<string> {
    const created = await service.updateCoupon(
      couponBody(name, offerId, String(discount)) as never,
      HQ_ACCESS,
      HQ_ACTOR,
    );
    return String(created._id);
  }

  function stored(id: string) {
    return couponModel.findById(id).lean().exec();
  }

  function editEvents(id: string) {
    return activityModel
      .find({ action: 'brand_coupon.updated', entity_id: id })
      .lean()
      .exec();
  }

  async function expectOutOfScope(work: Promise<unknown>) {
    const error = await work.then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as Error).message).toBe(ADMIN_GEO_OUT_OF_SCOPE);
  }

  it('refuses a Thailand admin who moves a Vietnam coupon onto a Thai offer, and writes nothing', async () => {
    const id = await seedCoupon('VN50A', VN_OFFER, 50);

    await expectOutOfScope(
      service.updateCoupon(
        { ...couponBody('HIJACK', TH_OFFER, '99'), id } as never,
        TH_ACCESS,
        TH_ACTOR,
      ),
    );

    const after = await stored(id);
    expect(String(after?.offer_id)).toBe(VN_OFFER.toHexString());
    expect(after).toMatchObject({ name: 'VN50A', code: 'VN50A', discount: 50 });
    await expect(editEvents(id)).resolves.toHaveLength(0);
  });

  it('refuses a Thailand admin who switches off a Vietnam coupon, and writes nothing', async () => {
    const id = await seedCoupon('VN50B', VN_OFFER, 50);

    await expectOutOfScope(
      service.updateCoupon(
        {
          ...couponBody('VN50B', TH_OFFER, '50'),
          id,
          disabled: true,
        } as never,
        TH_ACCESS,
        TH_ACTOR,
      ),
    );

    const after = await stored(id);
    expect(after?.disabled).toBe(false);
    expect(String(after?.offer_id)).toBe(VN_OFFER.toHexString());
    await expect(editEvents(id)).resolves.toHaveLength(0);
  });

  it('refuses a Thailand admin who moves a Thai coupon onto a Vietnam offer, and writes nothing', async () => {
    const id = await seedCoupon('TH10A', TH_OFFER, 10);

    await expectOutOfScope(
      service.updateCoupon(
        { ...couponBody('TH10A', VN_OFFER, '10'), id } as never,
        TH_ACCESS,
        TH_ACTOR,
      ),
    );

    const after = await stored(id);
    expect(String(after?.offer_id)).toBe(TH_OFFER.toHexString());
    await expect(editEvents(id)).resolves.toHaveLength(0);
  });

  it('refuses a Thailand admin who edits a coupon whose offer is gone, and lets head office edit it', async () => {
    const id = await seedCoupon('ORPHAN', GONE_OFFER, 20);

    await expectOutOfScope(
      service.updateCoupon(
        { ...couponBody('ORPHAN', TH_OFFER, '25'), id } as never,
        TH_ACCESS,
        TH_ACTOR,
      ),
    );
    const kept = await stored(id);
    expect(String(kept?.offer_id)).toBe(GONE_OFFER.toHexString());
    expect(kept?.discount).toBe(20);
    await expect(editEvents(id)).resolves.toHaveLength(0);

    await service.updateCoupon(
      { ...couponBody('ORPHAN', TH_OFFER, '25'), id } as never,
      HQ_ACCESS,
      HQ_ACTOR,
    );
    const rehomed = await stored(id);
    expect(String(rehomed?.offer_id)).toBe(TH_OFFER.toHexString());
    expect(rehomed?.discount).toBe(25);
    await expect(editEvents(id)).resolves.toHaveLength(1);
  });

  it('refuses a Thailand admin with 403, not a 500, on a legacy coupon whose offer id is not an ObjectId, and lets head office edit it', async () => {
    // `coupons.offer_id` is a Mixed path, so a legacy row can hold any string.
    const legacyId = new mongoose.Types.ObjectId();
    await couponModel.collection.insertOne({
      _id: legacyId,
      ...couponBody('LEGACY', TH_OFFER, '20'),
      offer_id: 'not-an-object-id',
      discount: 20,
      disabled: false,
    });
    const id = legacyId.toHexString();

    await expectOutOfScope(
      service.updateCoupon(
        { ...couponBody('LEGACY', TH_OFFER, '25'), id } as never,
        TH_ACCESS,
        TH_ACTOR,
      ),
    );
    const kept = await stored(id);
    expect(kept?.offer_id).toBe('not-an-object-id');
    expect(kept?.discount).toBe(20);
    await expect(editEvents(id)).resolves.toHaveLength(0);

    await service.updateCoupon(
      { ...couponBody('LEGACY', TH_OFFER, '25'), id } as never,
      HQ_ACCESS,
      HQ_ACTOR,
    );
    const rehomed = await stored(id);
    expect(String(rehomed?.offer_id)).toBe(TH_OFFER.toHexString());
    expect(rehomed?.discount).toBe(25);
  });

  it('refuses a region admin whose region leaves out Vietnam who moves or switches off a Vietnam coupon, and writes nothing', async () => {
    const id = await seedCoupon('VN50R', VN_OFFER, 50);

    await expectOutOfScope(
      service.updateCoupon(
        { ...couponBody('HIJACK', TH_OFFER, '99'), id } as never,
        REGION_ACCESS,
        REGION_ACTOR,
      ),
    );
    await expectOutOfScope(
      service.updateCoupon(
        {
          ...couponBody('VN50R', TH_OFFER, '50'),
          id,
          disabled: true,
        } as never,
        REGION_ACCESS,
        REGION_ACTOR,
      ),
    );

    const after = await stored(id);
    expect(String(after?.offer_id)).toBe(VN_OFFER.toHexString());
    expect(after).toMatchObject({
      name: 'VN50R',
      discount: 50,
      disabled: false,
    });
    await expect(editEvents(id)).resolves.toHaveLength(0);
  });

  it('lets a region admin move a Malaysia coupon onto a Thai offer, both in their region', async () => {
    const id = await seedCoupon('MY20', MY_OFFER, 20);

    await service.updateCoupon(
      { ...couponBody('MY20', TH_OFFER, '20'), id } as never,
      REGION_ACCESS,
      REGION_ACTOR,
    );

    const after = await stored(id);
    expect(String(after?.offer_id)).toBe(TH_OFFER.toHexString());
    const events = await editEvents(id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: REGION_ACTOR.id });
  });

  it('refuses a Thailand admin whose own Thai coupon head office moves to Vietnam mid-edit', async () => {
    const id = await seedCoupon('TH10RACE', TH_OFFER, 10);
    // Head office moves the coupon to the Vietnam offer after the Thai
    // admin's edit has read it, and before that edit saves.
    const original = couponModel.findByIdAndUpdate.bind(couponModel);
    let once = true;
    jest.spyOn(couponModel, 'findByIdAndUpdate').mockImplementation(((
      ...args: unknown[]
    ) => {
      const query = (
        original as (...a: unknown[]) => mongoose.Query<unknown, unknown>
      )(...args);
      if (once) {
        once = false;
        const exec = query.exec.bind(query);
        query.exec = (async () => {
          await couponModel.collection.updateOne(
            { _id: new mongoose.Types.ObjectId(id) },
            { $set: { offer_id: VN_OFFER, discount: 40 } },
          );
          return exec();
        }) as typeof query.exec;
      }
      return query;
    }) as never);

    await expectOutOfScope(
      service.updateCoupon(
        { ...couponBody('TH10RACE', TH_OFFER, '15'), id } as never,
        TH_ACCESS,
        TH_ACTOR,
      ),
    );

    const after = await stored(id);
    expect(String(after?.offer_id)).toBe(VN_OFFER.toHexString());
    expect(after?.discount).toBe(40);
    await expect(editEvents(id)).resolves.toHaveLength(0);
  });

  it('lets a Thailand admin edit a Thai coupon, with one event', async () => {
    const id = await seedCoupon('TH10B', TH_OFFER, 10);

    await service.updateCoupon(
      { ...couponBody('TH10B', TH_OFFER, '15'), id } as never,
      TH_ACCESS,
      TH_ACTOR,
    );

    const after = await stored(id);
    expect(after?.discount).toBe(15);
    const events = await editEvents(id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: TH_ACTOR.id });
    expect(events[0].metadata).toEqual({
      changes: [{ field: 'discount', from: 10, to: 15 }],
    });
  });

  it('lets a Thailand admin move a Thai coupon to another Thai offer', async () => {
    const id = await seedCoupon('TH10C', TH_OFFER, 10);

    await service.updateCoupon(
      { ...couponBody('TH10C', TH_OFFER_2, '10'), id } as never,
      TH_ACCESS,
      TH_ACTOR,
    );

    const after = await stored(id);
    expect(String(after?.offer_id)).toBe(TH_OFFER_2.toHexString());
    await expect(editEvents(id)).resolves.toHaveLength(1);
  });

  it('lets head office move a Vietnam coupon onto a Thai offer and rewrite it', async () => {
    const id = await seedCoupon('VN50C', VN_OFFER, 50);

    await service.updateCoupon(
      { ...couponBody('VN50C', TH_OFFER, '60'), id, disabled: true } as never,
      HQ_ACCESS,
      HQ_ACTOR,
    );

    const after = await stored(id);
    expect(String(after?.offer_id)).toBe(TH_OFFER.toHexString());
    expect(after).toMatchObject({ discount: 60, disabled: true });
    const events = await editEvents(id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: HQ_ACTOR.id });
  });

  it('answers a Thailand admin as before (null) for an id that names no coupon, and writes nothing', async () => {
    const id = new mongoose.Types.ObjectId().toHexString();

    await expect(
      service.updateCoupon(
        { ...couponBody('NOBODY', TH_OFFER, '10'), id } as never,
        TH_ACCESS,
        TH_ACTOR,
      ),
    ).resolves.toBeNull();

    await expect(stored(id)).resolves.toBeNull();
    await expect(editEvents(id)).resolves.toHaveLength(0);
  });
});
