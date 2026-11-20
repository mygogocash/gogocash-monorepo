import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { GOTOTRACK_ACTIVATION_EVENT_COLLECTION } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import {
  User,
  type UserDocument,
  UserSchema,
} from 'src/user/schemas/user.schema';

import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import {
  describeInvolveClickWritePortContract,
  type InvolveClickWriteContractHarness,
  type SeedRow,
  type StoredRow,
} from './involve-click-write.port.contract';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';

/**
 * #6465 Part 6: the click write port on a real MongoDB replica set. Skipped
 * unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 *
 * The links carry their real indexes, built from the schema, so a second
 * link of one identity meets the unique destination index's own
 * duplicate-key error and two inserts sent at once race on the server.
 *
 * The broken port runs on a second database whose four collections are views
 * that fail when read and take no write, so the adapter meets a real store
 * refusal and not a stub.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const USERS = 'users';
const OFFERS = 'offers';
const DEEPLINKS = 'deeplinks';
const RECEIPTS = GOTOTRACK_ACTIVATION_EVENT_COLLECTION;
const COLLECTIONS = [USERS, OFFERS, DEEPLINKS, RECEIPTS] as const;

describeLocalMongo(
  'MongoInvolveClickWriteAdapter on a real MongoDB (#6465 Part 6)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `involve_click_6465_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let deeplinks: Model<Deeplink>;
    let adapter: MongoInvolveClickWriteAdapter;
    let brokenAdapter: MongoInvolveClickWriteAdapter;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const failingDb = connection.useDb(`${database}_failing`, {
        useCache: true,
      });
      for (const name of COLLECTIONS) {
        await createFailingView(failingDb, `${name}_base`, name);
      }
      const offers = connection.model(Offer.name, OfferSchema);
      deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
      const users = connection.model<UserDocument>(User.name, UserSchema);
      expect(offers.collection.name).toBe(OFFERS);
      expect(deeplinks.collection.name).toBe(DEEPLINKS);
      expect(users.collection.name).toBe(USERS);
      for (const name of COLLECTIONS) {
        await connection.db!.createCollection(name);
      }
      // The unique fence of the links is the server's own.
      await deeplinks.createIndexes();
      adapter = new MongoInvolveClickWriteAdapter(offers, deeplinks, users);
      brokenAdapter = new MongoInvolveClickWriteAdapter(
        failingDb.model(Offer.name, OfferSchema),
        failingDb.model(Deeplink.name, DeeplinkSchema),
        failingDb.model<UserDocument>(User.name, UserSchema),
      );
    });

    afterAll(async () => {
      await connection
        ?.useDb(`${database}_failing`, { useCache: true })
        .dropDatabase()
        .catch(() => undefined);
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** `id` becomes `_id`; a link's `user_id` is stored as an ObjectId. */
    const stored = ({ id, ...fields }: SeedRow) => ({
      _id: new Types.ObjectId(id),
      ...fields,
      ...(typeof fields.user_id === 'string'
        ? { user_id: new Types.ObjectId(fields.user_id) }
        : {}),
    });

    const insert = async (collection: string, rows: readonly SeedRow[]) => {
      if (rows.length === 0) return;
      await connection.db!.collection(collection).insertMany(rows.map(stored));
    };

    /** Every row as stored, in `_id` order: each ObjectId as hex, no `__v`. */
    const read = async (collection: string): Promise<StoredRow[]> => {
      const rows = await connection
        .db!.collection(collection)
        .find({}, { projection: { __v: 0 }, sort: { _id: 1 } })
        .toArray();
      return rows.map(
        (found) =>
          Object.fromEntries(
            Object.entries(found).map(([key, value]) => [
              key,
              value instanceof Types.ObjectId ? value.toHexString() : value,
            ]),
          ) as StoredRow,
      );
    };

    function harness(): InvolveClickWriteContractHarness {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          for (const name of COLLECTIONS) {
            await connection.db!.collection(name).deleteMany({});
          }
        },
        seedUsers: (rows) => insert(USERS, rows),
        seedOffers: (rows) => insert(OFFERS, rows),
        seedDeeplinks: (rows) => insert(DEEPLINKS, rows),
        storedOffers: () => read(OFFERS),
        storedDeeplinks: () => read(DEEPLINKS),
        storedReceipts: () => read(RECEIPTS),
      };
    }

    describeInvolveClickWritePortContract('MongoDB', harness);

    describe('what only a real store shows', () => {
      beforeEach(async () => {
        await harness().reset();
      });

      it('holds the links under the unique destination index the duplicate answer rests on', async () => {
        const indexes = await connection.db!.collection(DEEPLINKS).indexes();

        expect(
          indexes.find(
            (index) =>
              index.name === 'affiliate_destination_identity_unique_v1',
          ),
        ).toMatchObject({
          key: {
            source: 1,
            user_id: 1,
            offer_id: 1,
            merchant_id: 1,
            destination_hash: 1,
          },
          unique: true,
          partialFilterExpression: {
            destination_hash: { $type: 'string' },
            source: { $type: 'string' },
          },
        });
      });

      it('stores a created link with the member as an ObjectId and the version key the route has always sent', async () => {
        await adapter.createDestinationLink({
          offerId: 7001,
          merchantId: 8001,
          userId: '0fa100000000000000000001',
          deeplink: 'https://invol.co/minted-7001',
          source: 'involve',
          destinationUrl: '',
          destinationHash: 'c'.repeat(64),
          clickedAt: new Date('2026-11-19T05:00:00.000Z'),
        });

        const [raw] = await connection
          .db!.collection(DEEPLINKS)
          .find({})
          .toArray();
        expect(raw.user_id).toBeInstanceOf(Types.ObjectId);
        expect(raw._id).toBeInstanceOf(Types.ObjectId);
        expect(raw.__v).toBe(0);
        expect(raw.click_date).toEqual([new Date('2026-11-19T05:00:00.000Z')]);
      });

      it('stores an Xtra click row with the member as an ObjectId, and a receipt with the member as text', async () => {
        await adapter.recordXtraClick({
          userId: '0fa100000000000000000001',
          offerId: 7001,
          merchantId: 8001,
          deeplink: 'https://invol.co/xtra-3001',
          clickedAt: new Date('2026-11-19T05:00:00.000Z'),
        });
        await adapter.insertManualActivationReceipt({
          id: '0fc100000000000000000001',
          user_id: '0fa100000000000000000001',
          merchant_id: '9001',
          offer_id: 9001,
          network_merchant_id: 9101,
          provider_offer_id: 7001,
          provider_merchant_id: 8001,
          catalog_offer_id: 9001,
          catalog_offer_source: 'manual',
          catalog_max_cap: 500,
          catalog_currency: 'THB',
          catalog_policy_version: 1,
          tracking_days: 30,
          confirm_days: 60,
          retention_days: 90,
          source: 'shop_detail_manual',
          deeplink: 'https://invol.co/manual-9001',
          expires_at: new Date('2027-02-17T05:00:00.000Z'),
          createdAt: new Date('2026-11-19T05:00:00.000Z'),
          updatedAt: new Date('2026-11-19T05:00:00.000Z'),
        });

        const [click] = await connection
          .db!.collection(DEEPLINKS)
          .find({})
          .toArray();
        const [stamped] = await connection
          .db!.collection(RECEIPTS)
          .find({})
          .toArray();
        expect(click.user_id).toBeInstanceOf(Types.ObjectId);
        expect(stamped._id).toBeInstanceOf(Types.ObjectId);
        expect(stamped.user_id).toBe('0fa100000000000000000001');
        // The driver wrote the receipt: no version key, no schema default.
        expect(Object.keys(stamped)).not.toContain('__v');
        expect(Object.keys(stamped)).not.toContain('detection_event_id');
      });

      it('lets the store refuse a second link of one identity with its own duplicate-key error, which the port answers as duplicate', async () => {
        const link = {
          offerId: 7001,
          merchantId: 8001,
          userId: '0fa100000000000000000001',
          deeplink: 'https://invol.co/minted-7001',
          source: 'involve',
          destinationUrl: '',
          destinationHash: 'c'.repeat(64),
          clickedAt: new Date('2026-11-19T05:00:00.000Z'),
        };
        await adapter.createDestinationLink(link);

        // What the store itself says to the same insert, outside the port.
        const refusal = await connection
          .db!.collection(DEEPLINKS)
          .insertOne({
            source: 'involve',
            user_id: new Types.ObjectId(link.userId),
            offer_id: 7001,
            merchant_id: 8001,
            destination_hash: link.destinationHash,
          })
          .catch((error: unknown) => error);

        expect(refusal).toMatchObject({ code: 11000 });
        await expect(
          adapter.createDestinationLink(link),
        ).resolves.toStrictEqual({ outcome: 'duplicate' });
      });
    });
  },
);
