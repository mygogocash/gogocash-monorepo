import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPartnerOrderNoticeAdapter } from './partner-order-notice.mongo.adapter';
import { describePartnerOrderNoticePortContract } from './partner-order-notice.port.contract';
import {
  PARTNER_ORDER_NOTICE_COLLECTION,
  PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX,
  PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
  PARTNER_ORDER_NOTICE_TTL_INDEX,
  PartnerOrderNotice,
  PartnerOrderNoticeSchema,
} from './schemas/partner-order-notice.schema';

/**
 * #6401 Part 4: the partner-order-notice port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 * The TTL index is created here the way the migration creates it. This spec
 * does not edit that migration.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoPartnerOrderNoticeAdapter on a real MongoDB (#6401)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_partner_notice_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let notices: Model<PartnerOrderNotice>;
    let broken: Model<PartnerOrderNotice>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      notices = connection.model(
        PartnerOrderNotice.name,
        PartnerOrderNoticeSchema,
      ) as never;
      await notices.createCollection();
      await notices.createIndexes();
      await createFailingView(
        connection,
        PARTNER_ORDER_NOTICE_COLLECTION,
        'partner_order_notices_failing',
      );
      broken = connection.model(
        `${PartnerOrderNotice.name}Failing`,
        PartnerOrderNoticeSchema,
        'partner_order_notices_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const stored = () =>
      connection.collection(PARTNER_ORDER_NOTICE_COLLECTION).find({}).toArray();

    describePartnerOrderNoticePortContract('MongoDB', () => ({
      port: () => new MongoPartnerOrderNoticeAdapter(notices),
      reset: async () => {
        await notices.deleteMany({});
      },
      stored,
      store: async (row) => {
        await connection
          .collection(PARTNER_ORDER_NOTICE_COLLECTION)
          .insertOne({ ...row });
      },
      brokenPort: () => new MongoPartnerOrderNoticeAdapter(broken),
    }));

    it('keeps the TTL index and the partner-time index', async () => {
      expect(notices.collection.name).toBe(PARTNER_ORDER_NOTICE_COLLECTION);
      expect(await notices.collection.indexes()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: PARTNER_ORDER_NOTICE_TTL_INDEX,
            key: { received_at: 1 },
            expireAfterSeconds: PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
          }),
          expect.objectContaining({
            name: PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX,
            key: { partner: 1, received_at: -1 },
          }),
        ]),
      );
    });
  },
);
