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
import { storedMediaAsset } from 'src/test-support/stored-media-asset';

import {
  type LoggedCommand,
  transactionCommandLog,
} from '../offer/testing/transaction-command-log';
import { MongoBrandWriteAdapter } from './brand-write.mongo.adapter';
import { describeBrandWritePortContract } from './brand-write.port.contract';
import { Brand, BrandSchema } from './schemas/brand.schema';

/**
 * #6464 Part 5: the brand write port on a real MongoDB replica set, with the
 * real `MongoTransactionAdapter`. Skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI (`npm run test:mongo`).
 *
 * The brands collection is created before the first test (a run cannot read
 * a collection created after its snapshot), with the schema's indexes built,
 * so the unique keys that refuse a create are the server's own. The broken
 * store is a view over it, which fails every read and refuses every write.
 * The MongoDB-only cases below pin what the store-neutral contract cannot:
 * the collection, its unique keys, that each write goes out in the run's
 * transaction when it is given a token and outside any when it is not, and
 * the committed read's command.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoBrandWriteAdapter on a real MongoDB (#6464 Part 5)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_brand_write_6464_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let brands: Model<Brand>;
    let broken: Model<Brand>;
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
      brands = connection.model(
        Brand.name,
        BrandSchema,
      ) as unknown as Model<Brand>;
      await brands.createCollection();
      await brands.createIndexes();
      await createFailingView(connection, 'brands', 'brands_failing');
      broken = connection.model(
        `${Brand.name}Failing`,
        BrandSchema,
        'brands_failing',
      ) as unknown as Model<Brand>;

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
        broken.create({ brand_name: 'Down', brand_slug: 'down' }),
      );
      const session = await connection.startSession();
      try {
        await sample(() =>
          session.withTransaction(() =>
            broken.create([{ brand_name: 'Down', brand_slug: 'down-2' }], {
              session,
            }),
          ),
        );
        await sample(() =>
          session.withTransaction(() =>
            broken.findByIdAndUpdate(
              new Types.ObjectId(),
              { $set: { logo: 'x' } },
              { returnDocument: 'after', runValidators: true, session },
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
      await brands.deleteMany({});
    };
    const stored = async () =>
      (await connection
        .collection('brands')
        .find({})
        .sort({ _id: 1 })
        .toArray()) as Array<Record<string, unknown>>;

    describeBrandWritePortContract('MongoDB', () => ({
      port: () => new MongoBrandWriteAdapter(brands),
      transactions,
      reset,
      insert: async (rows) => {
        if (rows.length > 0)
          await connection.collection('brands').insertMany([...rows]);
      },
      stored,
      idOf: (hex) => new Types.ObjectId(hex),
      brokenPort: () => new MongoBrandWriteAdapter(broken),
      isStoreDownError: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        typeof error.code === 'number' &&
        downCodes.has(error.code),
      isStoreDuplicate: (error) =>
        error instanceof mongoose.mongo.MongoServerError &&
        !(error instanceof DuplicateKeyError) &&
        isMongoDuplicateKey(error),
      isRefusedValue: (error) =>
        error instanceof mongoose.Error.ValidationError,
    }));

    describe('on MongoDB only', () => {
      beforeEach(reset);

      it('writes and reads the brands collection, whose sparse unique keys refuse a duplicate slug', async () => {
        expect(brands.collection.name).toBe('brands');
        const indexes = await connection.collection('brands').indexes();
        expect(
          indexes
            .filter((index) => index.unique)
            .map((index) => ({ key: index.key, sparse: index.sparse }))
            .sort((a, b) =>
              JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)),
            ),
        ).toEqual([
          { key: { brand_slug: 1 }, sparse: true },
          { key: { shop_slug: 1 }, sparse: true },
        ]);
      });

      describe('each call goes out as the service sent it', () => {
        const BRAND = new Types.ObjectId('646416c0ffee0000000000aa');
        const port = () => new MongoBrandWriteAdapter(brands);
        const log = transactionCommandLog(() => connection);
        const fields = (slug: string) => ({
          _id: BRAND,
          brand_name: 'Wire',
          brand_slug: slug,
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
        const commandOf = (row: LoggedCommand) =>
          JSON.parse((row as { command: string }).command) as Record<
            string,
            unknown
          >;

        it('a create given a token goes out in the run, as one insert of one document', async () => {
          const rows = await sent(() =>
            transactions().run((tx) =>
              port().createBrand(fields('wire-1'), tx),
            ),
          );

          expect(named(rows)).toEqual([
            'insert brands starts',
            'commitTransaction',
          ]);
          expect(commandOf(rows[0]).documents).toHaveLength(1);
        });

        it('a create given no token goes out outside any transaction, as one insert of one document', async () => {
          const rows = await sent(() =>
            port().createBrand(fields('wire-2'), null),
          );

          expect(named(rows)).toEqual(['insert brands none']);
          expect(commandOf(rows[0]).documents).toHaveLength(1);
        });

        it('the media write goes out in the run as one findAndModify by _id that $sets the fields and the write time, answers the new row and inserts none', async () => {
          await connection.collection('brands').insertOne(fields('wire-3'));
          const logo = storedMediaAsset(
            'https://media.gogocash.co/brands/w.webp',
          );

          const rows = await sent(() =>
            transactions().run((tx) =>
              port().setBrandMedia(
                BRAND,
                { logo: logo.url, logo_asset: logo },
                tx,
              ),
            ),
          );

          expect(named(rows)).toEqual([
            'findAndModify brands starts',
            'commitTransaction',
          ]);
          const command = commandOf(rows[0]);
          expect(command.query).toEqual({ _id: { $oid: BRAND.toHexString() } });
          expect(command.new).toBe(true);
          expect(command).not.toHaveProperty('upsert', true);
          const update = command.update as { $set: Record<string, unknown> };
          expect(Object.keys(update)).toEqual(['$set']);
          expect(Object.keys(update.$set).sort()).toEqual(
            ['logo', 'logo_asset', 'updatedAt'].sort(),
          );
        });

        it('the committed read goes out as one find by _id, outside any transaction, from the primary', async () => {
          await connection.collection('brands').insertOne(fields('wire-4'));

          const rows = await sent(() => port().committedBrand(BRAND));

          expect(named(rows)).toEqual(['find brands none']);
          expect((rows[0] as { command: string }).command).toBe(
            JSON.stringify({
              find: 'brands',
              filter: { _id: { $oid: BRAND.toHexString() } },
              limit: 1,
              singleBatch: true,
            }),
          );
          // The control: a read that names another mode carries it on the
          // wire, so its absence above is the primary, the driver's default.
          const control = await sent(() =>
            brands.findById(BRAND).read('secondaryPreferred').exec(),
          );
          expect(commandOf(control[0])).toHaveProperty('$readPreference', {
            mode: 'secondaryPreferred',
          });
        });
      });
    });
  },
);
