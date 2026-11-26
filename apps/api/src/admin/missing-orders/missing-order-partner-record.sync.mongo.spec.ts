import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MissingOrderPartnerRecordSync } from './missing-order-partner-record.sync';
import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';

/**
 * #6402 Part 34: the partner-record sync on a real MongoDB, through the real
 * adapter. No recording reaches the sync (its route is a cron), so this is the
 * one place its three reads and its compare-and-set run against a real server
 * together: what a run reads, what it writes, what it leaves alone, what it
 * counts, and the two limits it sets (1000 open claims, 20 lines of an order).
 * Local only: CI sets no QA_LOCAL_MONGO_URI, so this suite is skipped there.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const NOW = new Date('2026-11-12T00:00:00.000Z');
const SEEDED = new Date('2026-11-01T00:00:00.000Z');
const idOf = (kind: number, n: number) =>
  new Types.ObjectId(`66a7${kind}000000000000${String(n).padStart(7, '0')}`);
const MEMBER = idOf(1, 1);
const OTHER = idOf(1, 2);
const THIRD = idOf(1, 3);

/** A claim as the schema stores it; `createdAt` rises with `n`. */
const claim = (n: number, fields: Record<string, unknown> = {}) => ({
  _id: idOf(3, n),
  user_id: MEMBER,
  order_id: 'ORD-1001',
  status: 'under_review',
  notes: [],
  createdAt: new Date(Date.UTC(2026, 9, 1) + n * 1000),
  updatedAt: SEEDED,
  __v: 0,
  ...fields,
});

/** One order line as a generic network reports it: the order is in `adv_sub2`. */
const line = (
  n: number,
  order: string,
  status: string,
  fields: Record<string, unknown> = {},
) => ({
  _id: idOf(5, n),
  user_id: MEMBER,
  merchant_id: 1001,
  offer_name: 'Alpha Shop',
  conversion_id: `CV-${n}`,
  conversion_status: status,
  adv_sub2: order,
  datetime_conversion: new Date(Date.UTC(2026, 9, 1) + n * 1000),
  ...fields,
});

describeLocalMongo(
  'MissingOrderPartnerRecordSync on a real MongoDB (#6402 Part 34)',
  () => {
    jest.setTimeout(120_000);
    const database = `missing_order_sync_6402_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let claims: Model<MissionOrder>;
    let offers: Model<Offer>;
    let conversions: Model<Conversion>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      claims = connection.model(MissionOrder.name, MissionOrderSchema);
      offers = connection.model(Offer.name, OfferSchema);
      conversions = connection.model(Conversion.name, ConversionSchema);
      for (const model of [claims, offers, conversions] as Model<unknown>[]) {
        await model.createCollection();
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    beforeEach(async () => {
      await claims.collection.deleteMany({});
      await conversions.collection.deleteMany({});
    });

    afterEach(() => jest.restoreAllMocks());

    const syncOverTheRealAdapter = () =>
      new MissingOrderPartnerRecordSync(
        new MongoMissingOrdersAdapter(claims, offers, undefined, conversions),
      );
    const seed = async (
      claimRows: object[],
      conversionRows: object[] = [],
    ): Promise<void> => {
      await claims.collection.insertMany(
        claimRows.map((row) => ({ ...row })) as never[],
      );
      if (conversionRows.length > 0) {
        await conversions.collection.insertMany(
          conversionRows.map((row) => ({ ...row })) as never[],
        );
      }
    };
    const stored = async (n: number) =>
      (await claims.collection.findOne({ _id: idOf(3, n) })) as Record<
        string,
        unknown
      > | null;
    const everyClaim = async () =>
      Object.fromEntries(
        (await claims.collection.find().toArray()).map((row) => [
          String(row._id),
          row,
        ]),
      );

    /** Eight claims the run reads, two it does not, and the records they meet. */
    const mixedClaims = () => [
      claim(8, { status: 'approved' }),
      claim(9, { status: 'rejected' }),
      claim(1),
      claim(2, { status: 'pending', order_id: 'ORD-1002' }),
      claim(3, {
        status: 'investigating',
        user_id: OTHER,
        order_id: 'ORD-1003',
      }),
      claim(4, { order_id: undefined, orderId: 'ORD-1004' }),
      claim(5, { status: 'pending', user_id: 'not-an-id' }),
      claim(6, { status: 'pending', order_id: '  ' }),
      claim(7, {
        user_id: OTHER,
        order_id: 'ORD-1003',
        partner_record_status: 'pending',
        partner_record_conversion_ids: ['CV-3'],
        partner_record_linked_at: new Date('2026-11-02T00:00:00.000Z'),
      }),
      claim(10, { user_id: THIRD, order_id: 'ORD-1001' }),
    ];
    const mixedConversions = () => [
      line(1, 'ORD-1001', 'approved'),
      line(2, 'ORD-1002', 'rejected', {
        rejection_reason_type: 'cancelled_or_returned',
      }),
      line(3, 'ORD-1003', 'pending', { user_id: OTHER }),
      line(4, 'ORD-1004', 'approved'),
      line(5, 'ORD-1099', 'approved'),
    ];

    it('apply: confirms an approved record, rejects a rejected one with its reason, links a pending one without a decision, and leaves every other claim as it was', async () => {
      await seed(mixedClaims(), mixedConversions());
      const before = await everyClaim();

      const result = await syncOverTheRealAdapter().run({
        apply: true,
        now: NOW,
      });

      expect(result).toEqual({
        checked: 8,
        linked: 4,
        confirmed: 2,
        rejected: 1,
        unchanged: 1,
        raced: 0,
        failed: 0,
        capped: false,
      });
      expect(await stored(1)).toMatchObject({
        status: 'approved',
        resolved_at: NOW,
        resolved_by: 'partner_record',
        partner_record_status: 'approved',
        partner_record_conversion_ids: ['CV-1'],
        partner_record_linked_at: NOW,
      });
      expect(await stored(2)).toMatchObject({
        status: 'rejected',
        resolved_by: 'partner_record',
        rejection_reason_type: 'cancelled_or_returned',
        partner_record_status: 'rejected',
        partner_record_conversion_ids: ['CV-2'],
      });
      // The legacy `investigating` claim is read, and linked with no decision.
      expect(await stored(3)).toMatchObject({
        status: 'investigating',
        partner_record_status: 'pending',
        partner_record_conversion_ids: ['CV-3'],
        partner_record_linked_at: NOW,
      });
      expect(await stored(3)).not.toHaveProperty('resolved_by');
      // A claim that kept its order only in the legacy `orderId` field.
      expect(await stored(4)).toMatchObject({
        status: 'approved',
        partner_record_conversion_ids: ['CV-4'],
      });
      // Resolved claims are never read; a bad member id, a blank order, an
      // already linked claim and a member with no record are left alone.
      const after = await everyClaim();
      for (const n of [5, 6, 7, 8, 9, 10]) {
        expect(after[String(idOf(3, n))]).toEqual(before[String(idOf(3, n))]);
      }
    });

    it('dry-run: counts what a run would change and writes nothing', async () => {
      await seed(mixedClaims(), mixedConversions());
      const before = await everyClaim();

      const result = await syncOverTheRealAdapter().run({
        apply: false,
        now: NOW,
      });

      expect(result).toMatchObject({ checked: 8, linked: 4, confirmed: 2 });
      expect(await everyClaim()).toEqual(before);
    });

    it('a claim moved after its record was read is left as the admin set it, and counted as raced', async () => {
      await seed([claim(1)], [line(1, 'ORD-1001', 'approved')]);
      const original = conversions.find.bind(conversions);
      jest.spyOn(conversions, 'find').mockImplementation(((
        ...args: unknown[]
      ) => {
        const query = (original as (...a: unknown[]) => any)(...args);
        const exec = query.exec.bind(query);
        query.exec = async () => {
          const rows = await exec();
          await claims.collection.updateOne(
            { _id: idOf(3, 1) },
            { $set: { status: 'approved', resolved_by: 'admin-1' } },
          );
          return rows;
        };
        return query;
      }) as never);

      const result = await syncOverTheRealAdapter().run({
        apply: true,
        now: NOW,
      });

      expect(result).toMatchObject({ checked: 1, linked: 0, raced: 1 });
      expect(await stored(1)).toMatchObject({
        status: 'approved',
        resolved_by: 'admin-1',
      });
      expect(await stored(1)).not.toHaveProperty('partner_record_status');
    });

    it.each([
      [1002, true],
      [1000, false],
    ])(
      'given %i open claims > then a run checks the oldest 1000 and reports capped %s',
      async (count, capped) => {
        await seed(
          Array.from({ length: count }, (_, index) =>
            claim(100 + index, { status: 'pending', order_id: '  ' }),
          ),
        );

        const result = await syncOverTheRealAdapter().run({
          apply: false,
          now: NOW,
        });

        expect(result).toMatchObject({ checked: 1000, capped });
      },
    );

    it('reads the newest 20 lines of one order: the oldest line is left out of the link', async () => {
      await seed(
        [claim(1)],
        Array.from({ length: 21 }, (_, index) =>
          line(200 + index, 'ORD-1001', 'approved'),
        ),
      );

      await syncOverTheRealAdapter().run({ apply: true, now: NOW });

      const ids = (await stored(1))?.partner_record_conversion_ids as string[];
      expect(ids).toHaveLength(20);
      expect(ids).toContain('CV-220');
      expect(ids).not.toContain('CV-200');
    });
  },
);
