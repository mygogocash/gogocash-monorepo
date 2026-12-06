import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  createFailingView,
  createSlowView,
  isMaxTimeMSExpired,
} from 'src/test-support/mongo-port-contract';
import {
  MISSION_ORDER_COLLECTION,
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { describeAdminMoneyOperationsReadsContract } from './admin-money-operations-reads.port.contract';
import { MongoAdminMoneyOperationsAdapter } from './admin-money-operations.mongo.adapter';
import {
  describeAdminMoneyOperationsPortContract,
  idOf,
  type IndexShape,
  type SeedRow,
  type StoredRow,
} from './admin-money-operations.port.contract';
import { describeAdminMoneyOperationsConversionReadsSwitch } from './testing/admin-money-operations-conversion-reads-switch.scenarios';
import { describeAdminMoneyOperationsJournalSwitch } from './testing/admin-money-operations-journal-switch.scenarios';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from './schemas/admin-money-operation.schema';

/**
 * #6405 Part 3: the money-operation journal port on a real MongoDB replica
 * set. Skipped unless QA_LOCAL_MONGO_URI is a loopback URI
 * (`npm run test:mongo`).
 *
 * The connection sets `autoIndex: false` and `autoCreate: false`, as the API
 * does. The collections are created here and their indexes built from the
 * schemas, so the unique request id, the unique running lock and the unique
 * preview token are the server's own, and two runs started at once race on
 * the server.
 *
 * The broken port runs on a second database whose two collections are views
 * that fail when read and take no write, so the adapter meets a real store
 * refusal and not a stub.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RUNS = 'admin_money_operations';
const PREVIEWS = 'admin_money_operation_previews';
/** #6405 Part 4b: the conversion and missing-order claim reads. */
const CONVERSIONS = 'conversions';
const CLAIMS = MISSION_ORDER_COLLECTION;
const COLLECTIONS = [RUNS, PREVIEWS, CONVERSIONS, CLAIMS] as const;
/** The schema's timestamps and version key: Mongoose writes them, not the adapter. */
const MONGOOSE_FIELDS = new Set(['createdAt', 'updatedAt', '__v']);

describeLocalMongo(
  'MongoAdminMoneyOperationsAdapter on a real MongoDB (#6405 Part 3)',
  () => {
    jest.setTimeout(120_000);
    // A database name holds at most 63 characters; `_failing` is added below.
    const database = `admin_moneyops_6405_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let runs: Model<AdminMoneyOperation>;
    let previews: Model<AdminMoneyOperationPreview>;
    let conversions: Model<Conversion>;
    let claims: Model<MissionOrder>;
    let adapter: MongoAdminMoneyOperationsAdapter;
    let brokenAdapter: MongoAdminMoneyOperationsAdapter;
    let slowViews = 0;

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
      runs = connection.model(
        AdminMoneyOperation.name,
        AdminMoneyOperationSchema,
      );
      previews = connection.model(
        AdminMoneyOperationPreview.name,
        AdminMoneyOperationPreviewSchema,
      );
      conversions = connection.model(Conversion.name, ConversionSchema);
      claims = connection.model(MissionOrder.name, MissionOrderSchema);
      expect(runs.collection.name).toBe(RUNS);
      expect(previews.collection.name).toBe(PREVIEWS);
      expect(conversions.collection.name).toBe(CONVERSIONS);
      expect(claims.collection.name).toBe(CLAIMS);
      for (const name of COLLECTIONS) {
        await connection.db!.createCollection(name);
      }
      adapter = new MongoAdminMoneyOperationsAdapter(
        runs,
        previews,
        conversions,
        claims,
      );
      brokenAdapter = new MongoAdminMoneyOperationsAdapter(
        failingDb.model(AdminMoneyOperation.name, AdminMoneyOperationSchema),
        failingDb.model(
          AdminMoneyOperationPreview.name,
          AdminMoneyOperationPreviewSchema,
        ),
        failingDb.model(Conversion.name, ConversionSchema),
        failingDb.model(MissionOrder.name, MissionOrderSchema),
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

    const insert = async (collection: string, rows: readonly SeedRow[]) => {
      if (rows.length === 0) return;
      await connection.db!.collection(collection).insertMany(
        rows.map(({ id, ...fields }) => ({
          _id: new Types.ObjectId(id),
          ...fields,
        })),
      );
    };

    /** Every row as stored, in `_id` order: each ObjectId as hex, no Mongoose fields. */
    const read = async (collection: string): Promise<StoredRow[]> => {
      const rows = await connection
        .db!.collection(collection)
        .find({}, { sort: { _id: 1 } })
        .toArray();
      return rows.map(
        (found) =>
          Object.fromEntries(
            Object.entries(found)
              .filter(([key]) => !MONGOOSE_FIELDS.has(key))
              .map(([key, value]) => [
                key,
                value instanceof Types.ObjectId ? value.toHexString() : value,
              ]),
          ) as StoredRow,
      );
    };

    /** MongoDB's index list in the contract's store-neutral words. */
    const shapes = async (collection: string): Promise<IndexShape[]> => {
      const indexes = await connection.db!.collection(collection).indexes();
      return indexes
        .filter((index) => index.name !== '_id_')
        .map((index) => {
          const shape: IndexShape = {
            keys: index.key as Record<string, 1 | -1>,
            unique: index.unique === true,
          };
          if (index.partialFilterExpression) {
            shape.onlyWhere = index.partialFilterExpression;
          }
          if (typeof index.expireAfterSeconds === 'number') {
            shape.forgetAfterSeconds = index.expireAfterSeconds;
          }
          return shape;
        });
    };

    function harness() {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: async () => {
          for (const name of COLLECTIONS) {
            await connection.db!.collection(name).deleteMany({});
          }
          // The fences are the server's own, built from the schemas.
          await runs.createIndexes();
          await previews.createIndexes();
        },
        seedRuns: (rows: readonly SeedRow[]) => insert(RUNS, rows),
        seedPreviews: (rows: readonly SeedRow[]) => insert(PREVIEWS, rows),
        storedRuns: () => read(RUNS),
        storedPreviews: () => read(PREVIEWS),
        dropIndexes: async () => {
          for (const name of COLLECTIONS) {
            await connection.db!.collection(name).dropIndexes();
          }
        },
        indexes: async () => ({
          runs: await shapes(RUNS),
          previews: await shapes(PREVIEWS),
        }),
        isStoreDuplicate: isMongoDuplicateKey,
      };
    }

    describeAdminMoneyOperationsPortContract('MongoDB', harness);

    // #6405 Part 4a: the service's own journal and preview calls, on the same store.
    describeAdminMoneyOperationsJournalSwitch('MongoDB', harness);

    // #6405 Part 4b: the conversion and missing-order claim reads.
    function readsHarness() {
      return {
        port: () => adapter,
        brokenPort: () => brokenAdapter,
        reset: () => harness().reset(),
        seedConversions: (rows: readonly SeedRow[]) =>
          insert(CONVERSIONS, rows),
        seedClaims: (rows: readonly SeedRow[]) => insert(CLAIMS, rows),
        /** A view over the claims that sleeps `msPerRow` on each row it reads. */
        slowClaimsPort: async (msPerRow: number) => {
          const view = `${CLAIMS}_slow_${++slowViews}`;
          await createSlowView(connection, CLAIMS, view, msPerRow);
          return new MongoAdminMoneyOperationsAdapter(
            runs,
            previews,
            conversions,
            connection.model(
              `MissionOrderSlow${slowViews}`,
              MissionOrderSchema,
              view,
            ),
          );
        },
        isTimeLimit: isMaxTimeMSExpired,
      };
    }

    describeAdminMoneyOperationsReadsContract('MongoDB', readsHarness);
    describeAdminMoneyOperationsConversionReadsSwitch('MongoDB', readsHarness);

    describe('what only a real store shows', () => {
      beforeEach(async () => {
        await harness().reset();
      });

      it('names the fences as the schema does', async () => {
        await harness().dropIndexes();
        await adapter.ensureIndexes();
        const names = async (collection: string) =>
          (await connection.db!.collection(collection).indexes())
            .map((index) => index.name)
            .sort();
        expect(await names(RUNS)).toEqual([
          '_id_',
          'idempotency_key_1',
          'operation_1_started_at_-1',
          'uniq_running_lock_key',
        ]);
        expect(await names(PREVIEWS)).toEqual([
          '_id_',
          'token_1',
          'ttl_expires_at',
        ]);
      });

      it('answers ids as the stored ObjectIds and dates as dates', async () => {
        await adapter.startRun({
          idempotency_key: 'k1',
          operation: 'involve.reread_ids',
          lock_key: 'involve-ids:1',
          actor_id: 'admin-1',
          actor_label: 'Admin One',
          reason: 'Checked the partner report.',
          params_key: '{}',
          preview_token: 'tok-1',
          started_at: new Date('2026-11-20T03:00:00.000Z'),
        });
        const run = await adapter.findRun('k1');
        expect(run?._id).toBeInstanceOf(Types.ObjectId);
        expect(run?.started_at).toBeInstanceOf(Date);
      });

      it('stamps createdAt and updatedAt on a run it starts, as Model.create does', async () => {
        await adapter.startRun({
          idempotency_key: 'k1',
          operation: 'held_conversion.keep',
          lock_key: 'held:1',
          actor_id: 'admin-1',
          actor_label: 'Admin One',
          reason: 'Checked the partner report.',
          params_key: '{}',
          preview_token: 'tok-1',
          started_at: new Date('2026-11-20T03:00:00.000Z'),
        });
        const [stored] = await connection
          .db!.collection(RUNS)
          .find({})
          .toArray();
        expect(stored.createdAt).toBeInstanceOf(Date);
        expect(stored.updatedAt).toBeInstanceOf(Date);
        expect(stored.__v).toBe(0);
        expect(stored.progress).toEqual([]);
      });

      it('refuses a second running run on one lock with the server index named uniq_running_lock_key', async () => {
        await insert(RUNS, [
          {
            id: idOf(1),
            idempotency_key: 'k1',
            operation: 'held_conversion.release',
            lock_key: 'held:7',
            status: 'running',
            actor_id: 'admin-1',
            actor_label: 'Admin One',
            reason: 'Checked the partner report.',
            params_key: '{}',
            preview_token: 'tok-1',
            started_at: new Date('2026-11-20T03:00:00.000Z'),
          },
        ]);
        const refused = await connection
          .db!.collection(RUNS)
          .insertOne({
            idempotency_key: 'k2',
            lock_key: 'held:7',
            status: 'running',
          })
          .then(
            () => null,
            (error: unknown) => error as { code?: unknown; message?: string },
          );
        expect(refused?.code).toBe(11000);
        expect(refused?.message).toContain('uniq_running_lock_key');
        await expect(
          adapter.startRun({
            idempotency_key: 'k3',
            operation: 'held_conversion.release',
            lock_key: 'held:7',
            actor_id: 'admin-2',
            actor_label: 'Admin Two',
            reason: 'Checked the partner report.',
            params_key: '{}',
            preview_token: 'tok-3',
            started_at: new Date('2026-11-20T03:01:00.000Z'),
          }),
        ).resolves.toBe('duplicate');
      });
    });
  },
);
