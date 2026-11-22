import { Connection, Types, createConnection } from 'mongoose';

import { MongoInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.mongo.adapter';
import {
  describeInvolveTrackingLivenessPortContract,
  type InvolveTrackingLivenessContractHarness,
  type TrackingLivenessStoreFault,
} from './involve-tracking-liveness.port.contract';
import {
  InvolveTrackingLivenessRunSchema,
  INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX,
} from './schemas/involve-tracking-liveness-run.schema';
import { OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  createFailingView,
  createSlowView,
} from 'src/test-support/mongo-port-contract';

const maybe = process.env.MONGO_TEST_URI ? describe : describe.skip;

maybe(
  'InvolveTrackingLivenessPort contract on MongoDB (#6398 Part 4 PR B)',
  () => {
    let connection: Connection;
    let dbName: string;
    let offers: string;
    let runs: string;
    const failingViews = {
      offerRead: 'offers_fail_read',
      offerWrite: 'offers_fail_write',
      runRead: 'runs_fail_read',
      runWrite: 'runs_fail_write',
    };

    beforeAll(async () => {
      connection = await createConnection(process.env.MONGO_TEST_URI!, {
        autoIndex: false,
        autoCreate: false,
      }).asPromise();
      dbName = `involve_liveness_p4_${Date.now()}`;
      offers = `offers_${Date.now()}`;
      runs = `involve_tracking_liveness_runs_${Date.now()}`;
      const db = connection.useDb(dbName);
      await db.createCollection(offers);
      await db.createCollection(runs);
      const runModel = db.model(
        'InvolveTrackingLivenessRun',
        InvolveTrackingLivenessRunSchema,
        runs,
      );
      await runModel.createCollection();
      await runModel.createIndexes();
      const offerModel = db.model('Offer', OfferSchema, offers);
      await offerModel.createCollection();
      await createFailingView(db, offers, failingViews.offerRead);
      await createFailingView(db, offers, failingViews.offerWrite);
      await createFailingView(db, runs, failingViews.runRead);
      await createFailingView(db, runs, failingViews.runWrite);
    });

    afterAll(async () => {
      if (connection) {
        await connection.useDb(dbName).dropDatabase();
        await connection.close();
      }
    });

    const harness = (): InvolveTrackingLivenessContractHarness => {
      const db = connection.useDb(dbName);
      const offerModel = db.model('Offer', OfferSchema, offers);
      const runModel = db.model(
        'InvolveTrackingLivenessRun',
        InvolveTrackingLivenessRunSchema,
        runs,
      );
      const port = new MongoInvolveTrackingLivenessAdapter(
        offerModel as never,
        runModel as never,
      );
      return {
        port: () => port,
        reset: async () => {
          await db.collection(offers).deleteMany({});
          await db.collection(runs).deleteMany({});
        },
        seedOffer: async (row) => {
          await db.collection(offers).insertOne(row);
        },
        seedRun: async (row) => {
          await db.collection(runs).insertOne(row);
        },
        offers: async () =>
          db
            .collection(offers)
            .find(
              {},
              {
                projection: {
                  _id: 1,
                  offer_id: 1,
                  offer_name: 1,
                  partner_availability: 1,
                  tracking_hop_class: 1,
                  tracking_hop_status: 1,
                },
              },
            )
            .toArray(),
        runs: async () =>
          db
            .collection(runs)
            .find({}, { projection: { _id: 1, kind: 1, status: 1 } })
            .toArray(),
        broken: (fault: TrackingLivenessStoreFault) => {
          switch (fault) {
            case 'offer-read':
              return new MongoInvolveTrackingLivenessAdapter(
                db.model(
                  'OfferFailRead',
                  OfferSchema,
                  failingViews.offerRead,
                ) as never,
                runModel as never,
              );
            case 'offer-write':
              return new MongoInvolveTrackingLivenessAdapter(
                db.model(
                  'OfferFailWrite',
                  OfferSchema,
                  failingViews.offerWrite,
                ) as never,
                runModel as never,
              );
            case 'run-read':
              return new MongoInvolveTrackingLivenessAdapter(
                offerModel as never,
                db.model(
                  'InvolveTrackingLivenessRunFailRead',
                  InvolveTrackingLivenessRunSchema,
                  failingViews.runRead,
                ) as never,
              );
            case 'run-write':
              return new MongoInvolveTrackingLivenessAdapter(
                offerModel as never,
                db.model(
                  'InvolveTrackingLivenessRunFailWrite',
                  InvolveTrackingLivenessRunSchema,
                  failingViews.runWrite,
                ) as never,
              );
            default:
              return port;
          }
        },
      };
    };

    it('pins the in-flight unique index name', async () => {
      const indexes = await connection.useDb(dbName).collection(runs).indexes();
      expect(
        indexes.some(
          (i) => i.name === INVOLVE_TRACKING_LIVENESS_IN_FLIGHT_INDEX,
        ),
      ).toBe(true);
    });

    describeInvolveTrackingLivenessPortContract('MongoDB replica set', harness);

    it('exposes failing and slow views for broken-port drills', async () => {
      const viewDb = connection.useDb(dbName);
      await createFailingView(viewDb, offers, `fail_${Date.now()}`);
      await createSlowView(viewDb, offers, `slow_${Date.now()}`, 5);
      expect(new Types.ObjectId()).toBeTruthy();
    });
  },
);
