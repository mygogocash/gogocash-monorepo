import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  isMongoDuplicateKey,
} from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoOfferCreateAdapter } from './offer-create.mongo.adapter';
import { describeOfferCreatePortContract } from './offer-create.port.contract';
import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  type LoggedCommand,
  transactionCommandLog,
} from './testing/transaction-command-log';

/**
 * #6463 Part 16: the admin offer create port on a real MongoDB replica set,
 * with the real `MongoTransactionAdapter`. Skipped unless QA_LOCAL_MONGO_URI
 * is a loopback URI (`npm run test:mongo`).
 *
 * The offers collection is created before the first test (a run cannot read
 * a collection created after its snapshot), with the schema's indexes built,
 * so the unique keys that refuse a create are the server's own. The broken
 * store is a view over it, which fails every read and refuses every write.
 * The MongoDB-only cases below pin what the store-neutral contract cannot:
 * the collection, its unique keys, that each create goes out in the run's
 * transaction when it is given a token and outside any when it is not, and
 * the owner read's command.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoOfferCreateAdapter on a real MongoDB (#6463 Part 16)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_offer_create_6463_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let offers: Model<Offer>;
    let broken: Model<Offer>;
    /** The codes the failing view raises, sampled: a read and writes, in a run and outside. */
    const downCodes = new Set<number>();

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = connection.model(
        Offer.name,
        OfferSchema,
      ) as unknown as Model<Offer>;
      await offers.createCollection();
      await offers.createIndexes();
      await createFailingView(connection, 'offers', 'offers_failing');
      broken = connection.model(
        `${Offer.name}Failing`,
        OfferSchema,
        'offers_failing',
      ) as unknown as Model<Offer>;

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
      await sample(() =>
        broken.findById(new Types.ObjectId()).read('primary').exec(),
      );
      await sample(() =>
        broken.create({
          offer_id: 1,
          merchant_id: 1,
          offer_name: 'Down',
          source: 'manual',
        }),
      );
      const session = await connection.startSession();
      try {
        await sample(() =>
          session.withTransaction(() =>
            broken.create(
              [
                {
                  offer_id: 2,
                  merchant_id: 2,
                  offer_name: 'Down',
                  source: 'manual',
                },
              ],
              { session },
            ),
          ),
        );
      } finally {
        await session.endSession();
      }
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const transactions = () => new MongoTransactionAdapter(connection);
    const reset = async () => {
      await offers.deleteMany({});
    };
    const stored = async () =>
      (await connection
        .collection('offers')
        .find({})
        .sort({ _id: 1 })
        .toArray()) as Array<Record<string, unknown>>;

    describeOfferCreatePortContract('MongoDB', () => ({
      port: () => new MongoOfferCreateAdapter(offers),
      transactions,
      reset,
      insert: async (rows) => {
        if (rows.length > 0)
          await connection.collection('offers').insertMany([...rows]);
      },
      stored,
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () => new MongoOfferCreateAdapter(broken),
      isStoreDownError: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        typeof error.code === 'number' &&
        downCodes.has(error.code),
      isStoreDuplicate: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        !(error instanceof DuplicateKeyError) &&
        isMongoDuplicateKey(error),
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('writes and reads the offers collection, whose unique keys refuse a duplicate', async () => {
        expect(offers.collection.name).toBe('offers');
        const indexes = await connection.collection('offers').indexes();
        expect(
          indexes
            .filter((index) => index.unique)
            .map((index) => index.key)
            .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
        ).toEqual([
          { source: 1, offer_id: 1 },
          { source: 1, provider_external_id: 1 },
        ]);
      });

      describe('each call goes out as the service sent it', () => {
        const OFFER = new Types.ObjectId('646316c0ffee0000000000aa');
        const port = () => new MongoOfferCreateAdapter(offers);
        const log = transactionCommandLog(() => connection);
        const fields = (offerId: number) => ({
          _id: OFFER,
          offer_id: offerId,
          merchant_id: offerId,
          source: 'manual',
          offer_name: 'Wire',
        });

        /** Each command `work` sent: its name, collection and transaction. */
        const sent = async (work: () => Promise<unknown>) => {
          log.begin();
          let logged: LoggedCommand[];
          try {
            await work();
          } finally {
            logged = log.end() as LoggedCommand[];
          }
          return logged;
        };
        const named = (rows: LoggedCommand[]) =>
          rows.map((row) =>
            'collection' in row
              ? `${row.op} ${row.collection} ${row.transaction}`
              : row.op,
          );

        it('a create given a token goes out in the run, as one insert of one document', async () => {
          const rows = await sent(() =>
            transactions().run((tx) => port().create(fields(1), tx)),
          );

          expect(named(rows)).toEqual([
            'insert offers starts',
            'commitTransaction',
          ]);
          const insert = JSON.parse(
            (rows[0] as { command: string }).command,
          ) as { documents: unknown[] };
          expect(insert.documents).toHaveLength(1);
        });

        it('a create given no token goes out outside any transaction, as one insert of one document', async () => {
          const rows = await sent(() => port().create(fields(2), null));

          expect(named(rows)).toEqual(['insert offers none']);
          const insert = JSON.parse(
            (rows[0] as { command: string }).command,
          ) as { documents: unknown[] };
          expect(insert.documents).toHaveLength(1);
        });

        it('the owner read goes out as one find by _id, outside any transaction', async () => {
          await connection.collection('offers').insertOne(fields(3));

          const rows = await sent(() =>
            port().committedOffer(OFFER.toHexString()),
          );

          expect(named(rows)).toEqual(['find offers none']);
          const find = JSON.parse((rows[0] as { command: string }).command) as {
            filter: unknown;
            limit?: unknown;
          };
          expect(find.filter).toEqual({ _id: { $oid: OFFER.toHexString() } });
          expect((rows[0] as { command: string }).command).toBe(
            JSON.stringify({
              find: 'offers',
              filter: { _id: { $oid: OFFER.toHexString() } },
              limit: 1,
              singleBatch: true,
            }),
          );
          // The control: a read that names another mode carries it on the
          // wire, so its absence above is the primary, the driver's default.
          const control = await sent(() =>
            offers.findById(OFFER).read('secondaryPreferred').exec(),
          );
          expect(
            JSON.parse((control[0] as { command: string }).command),
          ).toHaveProperty('$readPreference', { mode: 'secondaryPreferred' });
        });
      });
    });
  },
);
