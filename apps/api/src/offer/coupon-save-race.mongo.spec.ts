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
 * #3960 races on a REAL replica set, in the style of
 * membership-plan-save-race.mongo.spec.ts: the read, the save and the event of
 * a brand coupon edit share one transaction, so the event's `from` is always
 * the value the save replaced, and two deletes at once record one event.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;
const ACTOR = { id: '65f0c0ffee1234567890abce', label: 'ops' };
const OFFER_ID = '65f0c0ffee1234567890abcf';

type Change = { field: string; from: unknown; to: unknown };

suite('Brand coupon save races (#3960)', () => {
  jest.setTimeout(120_000);
  const db = `brand_coupon_race_${process.pid}_${Date.now()}`;
  let c: mongoose.Connection;
  let coupon: mongoose.Model<Coupon>;
  let act: mongoose.Model<AdminActivityEvent>;
  let offers: OfferService;

  beforeAll(async () => {
    c = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, db), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    coupon = c.model<Coupon>(Coupon.name, CouponSchema);
    act = c.model<AdminActivityEvent>(
      AdminActivityEvent.name,
      AdminActivityEventSchema,
    );
    await coupon.createCollection();
    await act.createCollection();
    const positional = Array.from({ length: 23 }, () => ({}) as never);
    positional[5] = coupon as never;
    offers = new (
      OfferService as unknown as new (...args: never[]) => OfferService
    )(...positional);
    // Property-injected in Nest (offer.service.ts), so set them the same way:
    // the coupon write port over the coupon model (no offer is read here), and
    // the transaction port on its connection (#6463 Part 15).
    Object.assign(offers, {
      adminActivity: new AdminActivityService(
        new MongoAdminActivityAdapter(act),
      ),
      couponWrites: new MongoOfferCouponWriteAdapter(coupon, {} as never),
      transactions: new MongoTransactionAdapter(c),
    });
  });
  afterAll(async () => {
    await c?.dropDatabase();
    await c?.close();
  });
  afterEach(() => jest.restoreAllMocks());

  const body = (discount: string) => ({
    name: 'RACE',
    code: 'RACE',
    offer_id: OFFER_ID,
    discount,
    start_date: '2026-11-01',
    end_date: '2026-11-30',
  });

  async function seed(discount: string) {
    const created = await offers.updateCoupon(
      body(discount) as never,
      undefined,
      ACTOR,
    );
    return String(created._id);
  }

  async function editChanges(id: string): Promise<Change[]> {
    const rows = await act
      .find({ entity_id: id, action: 'brand_coupon.updated' })
      .lean();
    return rows.map(
      (row) => (row.metadata as { changes: Change[] }).changes[0],
    );
  }

  it('coupon edited by someone else mid-edit: event from is the replaced value', async () => {
    const id = await seed('10');
    const orig = coupon.findByIdAndUpdate.bind(coupon);
    let once = true;
    jest.spyOn(coupon, 'findByIdAndUpdate').mockImplementation(((
      ...a: unknown[]
    ) => {
      const q = (
        orig as (...args: unknown[]) => mongoose.Query<unknown, unknown>
      )(...a);
      if (once) {
        once = false;
        const exec = q.exec.bind(q);
        q.exec = (async () => {
          await coupon.collection.updateOne(
            { _id: new mongoose.Types.ObjectId(id) },
            { $set: { discount: 50 } },
          );
          return exec();
        }) as typeof q.exec;
      }
      return q;
    }) as never);

    await offers.updateCoupon({ ...body('15'), id } as never, undefined, ACTOR);

    expect(await editChanges(id)).toEqual([
      { field: 'discount', from: 50, to: 15 },
    ]);
    expect((await coupon.findById(id).lean())!.discount).toBe(15);
  });

  it('two edits at once: each event names the value it replaced, and the last one is stored', async () => {
    const id = await seed('10');

    await Promise.all([
      offers.updateCoupon({ ...body('20'), id } as never, undefined, ACTOR),
      offers.updateCoupon({ ...body('30'), id } as never, undefined, ACTOR),
    ]);

    const changes = await editChanges(id);
    expect(changes).toHaveLength(2);
    const first = changes.find((change) => change.from === 10)!;
    const second = changes.find((change) => change !== first)!;
    expect(first).toBeDefined();
    expect(second.from).toBe(first.to);
    expect((await coupon.findById(id).lean())!.discount).toBe(second.to);
  });

  it('two deletes at once: one deletes it, the other says it was already deleted, one event', async () => {
    const id = await seed('10');
    const archiver = { adminId: ACTOR.id, adminEmail: 'ops@gogocash.co' };

    const answers = await Promise.all([
      offers.archiveCoupon(id, archiver),
      offers.archiveCoupon(id, archiver),
    ]);

    expect(answers.map((answer) => answer.alreadyArchived).sort()).toEqual([
      false,
      true,
    ]);
    expect(
      await act.countDocuments({
        entity_id: id,
        action: 'brand_coupon.archived',
      }),
    ).toBe(1);
  });
});
