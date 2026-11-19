import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { describeOfferCouponWritePortContract } from './offer-coupon-write.port.contract';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  type LoggedCommand,
  transactionCommandLog,
} from './testing/transaction-command-log';

/**
 * #6463 Part 15: the coupon write port on a real MongoDB replica set, with the
 * real `MongoTransactionAdapter`. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 *
 * The collections are the models' own (`coupons`, `offers`), with no index
 * built. The broken store is a view over each, which fails every read and
 * refuses every write. The MongoDB-only cases below pin what the store-neutral
 * contract cannot: how `findById` reads each stored shape of an offer id, the
 * BSON types a row keeps (the audit event stores them), and that each write
 * and each read in a run goes out in the run's transaction.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const idAt = (n: number) => n.toString(16).padStart(24, '0');
const oid = (n: number) => new Types.ObjectId(idAt(n));

describeLocalMongo(
  'MongoOfferCouponWriteAdapter on a real MongoDB (#6463 Part 15)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_coupon_write_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let coupons: Model<Coupon>;
    let offers: Model<Offer>;
    let brokenCoupons: Model<Coupon>;
    let brokenOffers: Model<Offer>;
    /** The codes the failing views raise, sampled: reads and writes, in a run and outside. */
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      coupons = connection.model(Coupon.name, CouponSchema);
      offers = connection.model(Offer.name, OfferSchema);
      for (const model of [coupons, offers]) {
        await model.createCollection();
        await createFailingView(
          connection,
          model.collection.name,
          `${model.collection.name}_failing`,
        );
      }
      expect(coupons.collection.name).toBe('coupons');
      expect(offers.collection.name).toBe('offers');
      const failing = <T>(model: Model<T>, schema: unknown) =>
        connection.model(
          `${model.modelName}Failing`,
          schema as never,
          `${model.collection.name}_failing`,
        ) as unknown as Model<T>;
      brokenCoupons = failing(coupons, CouponSchema);
      brokenOffers = failing(offers, OfferSchema);
      const sample = async (run: () => Promise<unknown>) => {
        const error = await run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (thrown: unknown) => thrown as { code?: unknown },
        );
        if (typeof error.code !== 'number') throw error;
        downCodes.add(error.code);
      };
      /** `work` in a transaction of its own, as the adapter's calls run. */
      const inTransaction = async (
        work: (session: mongoose.ClientSession) => Promise<unknown>,
      ) => {
        const session = await connection.startSession();
        try {
          return await session.withTransaction(() => work(session));
        } finally {
          await session.endSession();
        }
      };
      // A coupon the schema accepts, so the write reaches the server.
      const valid = {
        name: 'x',
        start_date: '2026-11-01',
        end_date: '2026-12-01',
      };
      await sample(() => brokenCoupons.find({}).lean());
      await sample(() => brokenOffers.find({}).lean());
      await sample(() => brokenCoupons.create([valid]));
      await sample(() =>
        inTransaction((session) =>
          brokenCoupons.find({}).session(session).lean().exec(),
        ),
      );
      await sample(() =>
        inTransaction((session) => brokenCoupons.create([valid], { session })),
      );
      await sample(() =>
        inTransaction((session) =>
          brokenCoupons
            .findOneAndUpdate({}, { $set: { name: 'x' } }, { session })
            .exec(),
        ),
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () => new MongoOfferCouponWriteAdapter(coupons, offers);
    const transactions = () => new MongoTransactionAdapter(connection);
    const reset = async () => {
      await Promise.all([coupons.deleteMany({}), offers.deleteMany({})]);
    };

    describeOfferCouponWritePortContract('MongoDB', () => ({
      port: adapter,
      transactions,
      reset,
      insertCoupons: async (rows) => {
        await coupons.collection.insertMany(rows);
      },
      insertOffers: async (rows) => {
        await offers.collection.insertMany(rows);
      },
      storedCoupon: async (id) =>
        coupons.collection.findOne({ _id: new Types.ObjectId(id) }),
      storedCouponIds: async () =>
        (await coupons.collection.find({}, { sort: { _id: 1 } }).toArray()).map(
          (row) => String(row._id),
        ),
      idOf: (hex) => new Types.ObjectId(hex),
      idAt,
      brokenPort: () =>
        new MongoOfferCouponWriteAdapter(brokenCoupons, brokenOffers),
      isStoreDownError: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        typeof error.code === 'number' &&
        downCodes.has(error.code),
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      describe('findOfferCountries reads each stored shape of an offer id as findById does', () => {
        beforeEach(async () => {
          await offers.collection.insertMany([
            { _id: oid(11), countries_iso: ['TH'], countries: 'Thailand' },
            { _id: oid(12), countries_iso: ['VN'], countries: 'Vietnam' },
          ]);
        });

        it.each([
          ['an id', oid(11)],
          ['the id as text', idAt(11)],
          ['a list holding the id', [oid(11)]],
          ['an object whose _id is the id', { _id: oid(11) }],
        ])('%s finds the offer', async (_shape, value) => {
          await expect(adapter().findOfferCountries(value)).resolves.toEqual({
            _id: oid(11),
            countries_iso: ['TH'],
            countries: 'Thailand',
          });
        });

        it.each([
          ['null', null],
          ['nothing', undefined],
        ])('%s finds no offer', async (_shape, value) => {
          await expect(adapter().findOfferCountries(value)).resolves.toBeNull();
        });

        it.each([
          ['text that is not an id', 'not-an-id'],
          ['twelve characters of text', 'abcdefghijkl'],
          ['a number', 42],
        ])('%s throws a cast error', async (_shape, value) => {
          await expect(
            adapter().findOfferCountries(value),
          ).rejects.toMatchObject({ name: 'CastError' });
        });
      });

      it('keeps the BSON types the store answers: ids stay ObjectIds and dates stay dates', async () => {
        await coupons.collection.insertOne({
          _id: oid(101),
          name: 'Typed',
          offer_id: oid(11),
          start_date: '2026-11-01',
          end_date: '2026-12-01',
          createdAt: new Date('2026-10-01T00:00:00.000Z'),
        });

        const [read, updated, created] = await transactions().run(
          async (tx) => [
            await adapter().findCouponInRun(idAt(101), tx),
            await adapter().updateCoupon(
              idAt(101),
              { offer_id: idAt(12), discount: 5 },
              tx,
            ),
            await adapter().createCoupon(
              {
                offer_id: idAt(11),
                name: 'Made',
                start_date: '2026-11-01',
                end_date: '2026-12-01',
              },
              tx,
            ),
          ],
        );

        for (const row of [read, updated, created]) {
          expect(row?._id).toBeInstanceOf(Types.ObjectId);
          expect(row?.offer_id).toBeInstanceOf(Types.ObjectId);
          expect(row?.createdAt).toBeInstanceOf(Date);
        }
        expect(updated?.offer_id).toEqual(oid(12));
        expect(updated?.updatedAt).toBeInstanceOf(Date);
      });

      it("sends each read and write of a run in the run's transaction, and the reads outside a run in none", async () => {
        await coupons.collection.insertOne({
          _id: oid(101),
          name: 'Marked',
          offer_id: oid(11),
          start_date: '2026-11-01',
          end_date: '2026-12-01',
        });
        await offers.collection.insertOne({
          _id: oid(11),
          countries_iso: ['TH'],
        });
        const log = transactionCommandLog(() => connection);
        log.begin();
        await adapter().findCouponOfferId(idAt(101));
        await adapter().findOfferCountries(idAt(11));
        await transactions().run(async (tx) => {
          await adapter().findCouponInRun(idAt(101), tx);
          await adapter().findOfferCountries(idAt(11), tx);
          await adapter().updateCoupon(
            idAt(101),
            { offer_id: idAt(11), discount: 7 },
            tx,
          );
          await adapter().couponExists(idAt(101), tx);
          await adapter().createCoupon(
            {
              offer_id: idAt(11),
              name: 'Made',
              start_date: '2026-11-01',
              end_date: '2026-12-01',
            },
            tx,
          );
          await adapter().archiveIfLive(
            idAt(101),
            { archived_at: new Date(), disabled: true },
            tx,
          );
        });
        const marks = (log.end() as LoggedCommand[]).map((entry) =>
          'collection' in entry
            ? `${entry.op} ${entry.collection} ${entry.transaction}`
            : entry.op,
        );

        expect(marks).toEqual([
          'find coupons none',
          'find offers none',
          'find coupons starts',
          'find offers in',
          'findAndModify coupons in',
          'find coupons in',
          'insert coupons in',
          'findAndModify coupons in',
          'commitTransaction',
        ]);
      });
    });
  },
);
