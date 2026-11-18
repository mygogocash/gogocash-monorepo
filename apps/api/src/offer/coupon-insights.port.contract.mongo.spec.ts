import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoCouponInsightsAdapter } from './coupon-insights.mongo.adapter';
import {
  describeCouponInsightsLegacyCountContract,
  describeCouponInsightsPortContract,
} from './coupon-insights.port.contract';
import { plainRows } from './offer-plain-rows';
import {
  CouponActivity,
  CouponActivitySchema,
} from './schemas/coupon-activity.schema';
import { Coupon, CouponSchema } from './schemas/coupon.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 14: the coupon insights port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The collections are the models' own (`coupons`, `coupon_activities`,
 * `offers`). The activities build their indexes, so the unique `dedupe_key` the
 * upserts rely on is the server's own and not a stand-in's. The broken store is
 * a view over each of the three collections, which fails every read and
 * refuses every write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const HEX_ID = /^[a-f0-9]{24}$/i;
const ID_FIELDS = ['_id', 'offer_id', 'coupon_id', 'brand_id'] as const;
const idAt = (n: number) => n.toString(16).padStart(24, '0');

type Row = Record<string, unknown>;

describeLocalMongo(
  'MongoCouponInsightsAdapter on a real MongoDB (#6463 Part 14)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_coupon_insights_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let coupons: Model<Coupon>;
    let activities: Model<CouponActivity>;
    let offers: Model<Offer>;
    let brokenCoupons: Model<Coupon>;
    let brokenActivities: Model<CouponActivity>;
    let brokenOffers: Model<Offer>;
    /** What the failing views raise, sampled once. */
    let downSamples: Error[] = [];

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      coupons = connection.model(Coupon.name, CouponSchema);
      activities = connection.model(CouponActivity.name, CouponActivitySchema);
      offers = connection.model(Offer.name, OfferSchema);
      for (const model of [coupons, activities, offers]) {
        await model.createCollection();
      }
      // The unique fence the upserts rely on is the server's own.
      await activities.createIndexes();
      expect(coupons.collection.name).toBe('coupons');
      expect(activities.collection.name).toBe('coupon_activities');
      expect(offers.collection.name).toBe('offers');

      for (const model of [coupons, activities, offers]) {
        await createFailingView(
          connection,
          model.collection.name,
          `${model.collection.name}_failing`,
        );
      }
      const failing = <T>(model: Model<T>, schema: unknown) =>
        connection.model(
          `${model.modelName}Failing`,
          schema as never,
          `${model.collection.name}_failing`,
        ) as unknown as Model<T>;
      brokenCoupons = failing(coupons, CouponSchema);
      brokenActivities = failing(activities, CouponActivitySchema);
      brokenOffers = failing(offers, OfferSchema);
      const sample = (run: () => Promise<unknown>) =>
        run().then(
          () => {
            throw new Error('the failing view answered');
          },
          (error: unknown) => error as Error,
        );
      downSamples = [
        await sample(() => brokenCoupons.find({}).lean()),
        await sample(() => brokenCoupons.exists({})),
        await sample(() => brokenActivities.countDocuments({})),
        await sample(() => brokenActivities.find({}).lean()),
        await sample(() => brokenOffers.find({}).lean()),
        // A write to a view is refused, with another message than a read's.
        await sample(() =>
          brokenActivities.updateOne(
            { dedupe_key: 'x' },
            { $setOnInsert: { dedupe_key: 'x' } },
            { upsert: true },
          ),
        ),
        await sample(() =>
          brokenCoupons.updateOne(
            { _id: new Types.ObjectId() },
            [{ $set: { quantity_used: 1 } }],
            { updatePipeline: true },
          ),
        ),
      ];
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const adapter = () =>
      new MongoCouponInsightsAdapter(coupons, activities, offers);

    function stored(row: Row): Row {
      const out: Row = { ...row };
      for (const field of ID_FIELDS) {
        const value = out[field];
        if (typeof value === 'string' && HEX_ID.test(value)) {
          out[field] = new Types.ObjectId(value);
        }
      }
      return out;
    }

    const reset = async () => {
      await Promise.all([
        coupons.deleteMany({}),
        activities.deleteMany({}),
        offers.deleteMany({}),
      ]);
    };

    const isDownError = (error: unknown) =>
      error instanceof Error &&
      downSamples.some(
        (sample) =>
          sample.name === error.name && sample.message === error.message,
      );

    const harness = () => ({
      port: adapter,
      reset,
      insertCoupons: async (rows: Row[]) => {
        await coupons.collection.insertMany(rows.map(stored));
      },
      insertOffers: async (rows: Row[]) => {
        await offers.collection.insertMany(rows.map(stored));
      },
      insertActivities: async (rows: Row[]) => {
        await activities.collection.insertMany(rows.map(stored));
      },
      storedActivities: async () =>
        plainRows(await activities.collection.find({}).toArray()),
      storedCoupon: async (id: string) => {
        const row = await coupons.collection.findOne({
          _id: new Types.ObjectId(id),
        });
        return row === null ? null : plainRows([row])[0];
      },
      idAt,
      brokenPort: () =>
        new MongoCouponInsightsAdapter(
          brokenCoupons,
          brokenActivities,
          brokenOffers,
        ),
      isStoreDownError: isDownError,
    });

    describeCouponInsightsPortContract('MongoDB', harness);
    describeCouponInsightsLegacyCountContract('MongoDB', harness);

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('the activities have the unique dedupe_key index the upserts rely on', async () => {
        const indexes = await activities.collection.indexes();
        const dedupe = indexes.find(
          (index) => JSON.stringify(index.key) === '{"dedupe_key":1}',
        );

        expect(dedupe?.unique).toBe(true);
      });

      it('a row stored outside the port under a stored dedupe key is refused by the server', async () => {
        const row = { dedupe_key: 'taken', event_type: 'view' };
        await activities.collection.insertOne(row);

        await expect(
          activities.collection.insertOne({
            ...row,
            _id: new Types.ObjectId(),
          }),
        ).rejects.toMatchObject({ code: 11000 });
      });

      it('answers a coupon that stores its offer id as text with that offer joined', async () => {
        const offerId = idAt(11);
        await offers.collection.insertOne({
          _id: new Types.ObjectId(offerId),
          offer_name: 'Shop',
          countries_iso: ['TH'],
        });
        await coupons.collection.insertOne({
          _id: new Types.ObjectId(idAt(101)),
          name: 'Text offer',
          offer_id: offerId,
        });

        const row = await adapter().findCouponForInsights(idAt(101));

        expect(row?.offer_id).toEqual({
          _id: offerId,
          offer_name: 'Shop',
          countries_iso: ['TH'],
        });
      });

      it('fails a coupon read whose stored offer id is text that is not an id, as the lookup cannot cast it', async () => {
        await coupons.collection.insertOne({
          _id: new Types.ObjectId(idAt(102)),
          name: 'Bad text',
          offer_id: 'not-an-id',
        });

        await expect(adapter().findCouponOfferScope(idAt(102))).rejects.toThrow(
          /Cast to ObjectId failed/,
        );
        await expect(
          adapter().findCouponForInsights(idAt(102)),
        ).rejects.toThrow(/Cast to ObjectId failed/);
      });
    });
  },
);
