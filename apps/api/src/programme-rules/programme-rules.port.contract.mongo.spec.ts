import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  storedRows,
} from 'src/test-support/mongo-port-contract';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

import { MongoProgrammeRulesAdapter } from './programme-rules.mongo.adapter';
import { describeProgrammeRulesPortContract } from './programme-rules.port.contract';
import {
  ProgrammeRulesRecord,
  ProgrammeRulesRecordSchema,
  PROGRAMME_RULES_SEQUENCE_INDEX,
} from './schemas/programme-rules-record.schema';

/**
 * #6396 Part 3: the programme-rules port on a real MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoProgrammeRulesAdapter on a real MongoDB (#6396)',
  () => {
    jest.setTimeout(60_000);
    const database = `data_access_programme_rules_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let records: Model<ProgrammeRulesRecord>;
    let offers: Model<Offer>;
    let broken: Model<ProgrammeRulesRecord>;
    let brokenOffers: Model<Offer>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      records = connection.model(
        ProgrammeRulesRecord.name,
        ProgrammeRulesRecordSchema,
      ) as never;
      await records.createCollection();
      await records.createIndexes();
      offers = connection.model(Offer.name, OfferSchema);
      await offers.createCollection();
      await createFailingView(
        connection,
        records.collection.name,
        'programme_rules_failing',
      );
      await createFailingView(
        connection,
        offers.collection.name,
        'offers_failing',
      );
      broken = connection.model(
        `${ProgrammeRulesRecord.name}Failing`,
        ProgrammeRulesRecordSchema,
        'programme_rules_failing',
      ) as never;
      brokenOffers = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeProgrammeRulesPortContract('MongoDB', () => ({
      port: () => new MongoProgrammeRulesAdapter(records, offers as never),
      reset: async () => {
        await records.deleteMany({});
        await offers.deleteMany({});
        await records.createIndexes();
      },
      prepareInsertionOrder: async () => {
        await records.collection.dropIndex(PROGRAMME_RULES_SEQUENCE_INDEX);
      },
      restoreStoreOrder: async () => {
        await records.createIndexes();
      },
      stored: () => storedRows(connection, records.collection.name),
      storeRaw: async (row) => {
        await connection
          .collection(records.collection.name)
          .insertOne({ ...row });
      },
      storeOffer: async (row) => {
        await connection
          .collection(offers.collection.name)
          .insertOne({ ...row });
      },
      brokenPort: () =>
        new MongoProgrammeRulesAdapter(broken, brokenOffers as never),
    }));

    it('keeps the programme_rules collection and its unique sequence index', async () => {
      expect(records.collection.name).toBe('programme_rules');
      const indexes = await records.collection.indexes();
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: PROGRAMME_RULES_SEQUENCE_INDEX,
            key: { source: 1, programme_id: 1, kind: 1, sequence: -1 },
            unique: true,
          }),
        ]),
      );
    });

    it('stores a hex offer_ref as an ObjectId', async () => {
      await records.deleteMany({});
      const offerRef = 'aaaaaaaaaaaaaaaaaaaaaaaa';
      const port = new MongoProgrammeRulesAdapter(records, offers as never);
      const stored = await port.append({
        source: 'involve',
        programme_id: '4242',
        kind: 'operator',
        sequence: 1,
        allowed_methods: ['content_sites'],
        prohibited_methods: ['email'],
        cashback: 'allowed',
        recorded_at: new Date('2026-11-15T05:00:00.000Z'),
        offer_ref: offerRef,
      });
      expect(stored).toBe(true);
      const row = await connection
        .collection('programme_rules')
        .findOne({ programme_id: '4242', sequence: 1 });
      expect(row?.offer_ref).toBeInstanceOf(mongoose.Types.ObjectId);
      expect(String(row?.offer_ref)).toBe(offerRef);
    });
  },
);
