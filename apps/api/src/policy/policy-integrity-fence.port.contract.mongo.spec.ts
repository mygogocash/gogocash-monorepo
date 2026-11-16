import mongoose, { type Connection, type Model } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoPolicyIntegrityFenceAdapter } from './policy-integrity-fence.mongo.adapter';
import { describePolicyIntegrityFencePortContract } from './policy-integrity-fence.port.contract';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import {
  PolicyCategorySource,
  PolicyCategorySourceSchema,
} from './schemas/policy-category-source.schema';
import {
  PolicyIntegrityState,
  PolicyIntegrityStateSchema,
} from './schemas/policy-integrity-state.schema';
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from './schemas/policy-lifecycle-command.schema';
import {
  PolicyMediaAssetRegistry,
  PolicyMediaAssetRegistrySchema,
} from './schemas/policy-media-asset-registry.schema';
import {
  PolicyMediaCleanup,
  PolicyMediaCleanupSchema,
} from './schemas/policy-media-cleanup.schema';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandSchema,
} from './schemas/policy-media-write-command.schema';
import { Policy, PolicySchema } from './schemas/policy.schema';

/**
 * #6462 Part 2. The fence port on a real replica set, and the service's
 * transaction rolled back by a view write. Fail points are off on this
 * server, so the view is the failure after the epoch write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const VIEW = 'policy_integrity_states_failing';

function storeCode(error: unknown): number | undefined {
  const seen = new Set<unknown>();
  let current = error;
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    if (
      'code' in current &&
      typeof (current as { code?: unknown }).code === 'number'
    ) {
      return (current as { code: number }).code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

describeLocalMongo(
  'MongoPolicyIntegrityFenceAdapter on a real MongoDB (#6462)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_policy_fence_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let offers: Model<Offer>;
    let policies: Model<Policy>;
    let sources: Model<PolicyCategorySource>;
    let states: Model<PolicyIntegrityState>;
    let commands: Model<PolicyLifecycleCommand>;
    let writeCommands: Model<PolicyMediaWriteCommand>;
    let cleanups: Model<PolicyMediaCleanup>;
    let registries: Model<PolicyMediaAssetRegistry>;
    let brokenStates: Model<PolicyIntegrityState>;

    const adapter = () =>
      new MongoPolicyIntegrityFenceAdapter(
        connection,
        categories,
        offers,
        policies,
        sources,
        states,
        commands,
        writeCommands,
        cleanups,
        registries,
      );

    const service = () =>
      new PolicyIntegrityFenceService(
        adapter(),
        adapter(),
        new MongoTransactionAdapter(connection),
      );

    async function reset(): Promise<void> {
      await states.collection.deleteMany({});
    }

    async function seed(
      status: 'ready' | 'failed',
      version: number,
    ): Promise<void> {
      await reset();
      await states.collection.insertOne({
        key: 'category-integrity',
        status,
        migration_version: version,
        write_epoch: 0,
      });
    }

    async function epoch(): Promise<number | null> {
      const row = await states.collection.findOne({
        key: 'category-integrity',
      });
      if (!row) return null;
      return row.write_epoch as number;
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      categories = connection.model(Category.name, CategorySchema);
      offers = connection.model(Offer.name, OfferSchema);
      policies = connection.model(Policy.name, PolicySchema);
      sources = connection.model(
        PolicyCategorySource.name,
        PolicyCategorySourceSchema,
      );
      states = connection.model(
        PolicyIntegrityState.name,
        PolicyIntegrityStateSchema,
      );
      commands = connection.model(
        PolicyLifecycleCommand.name,
        PolicyLifecycleCommandSchema,
      );
      writeCommands = connection.model(
        PolicyMediaWriteCommand.name,
        PolicyMediaWriteCommandSchema,
      );
      cleanups = connection.model(
        PolicyMediaCleanup.name,
        PolicyMediaCleanupSchema,
      );
      registries = connection.model(
        PolicyMediaAssetRegistry.name,
        PolicyMediaAssetRegistrySchema,
      );
      await Promise.all(
        [
          categories,
          offers,
          policies,
          sources,
          states,
          commands,
          writeCommands,
          cleanups,
          registries,
        ].map(async (model) => {
          await model.createCollection();
          await model.createIndexes();
        }),
      );
      await createFailingView(connection, states.collection.name, VIEW);
      brokenStates = connection.model(
        'PolicyIntegrityStateFailing',
        PolicyIntegrityStateSchema,
        VIEW,
      );
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePolicyIntegrityFencePortContract('MongoDB', () => ({
      port: adapter,
      transactions: () => new MongoTransactionAdapter(connection),
      reset,
      seedReady: () => seed('ready', 2),
      seedStale: () => seed('failed', 2),
      epoch,
      failInside: async (tx) => {
        await connection
          .collection(VIEW)
          .insertOne({ n: 1 }, { session: mongoSessionOf(tx) });
      },
      brokenPort: () =>
        new MongoPolicyIntegrityFenceAdapter(
          connection,
          categories,
          offers,
          policies,
          sources,
          brokenStates,
          commands,
          writeCommands,
          cleanups,
          registries,
        ),
      downPort: () =>
        new MongoPolicyIntegrityFenceAdapter(
          {
            db: {
              admin: () => ({
                command: async () => {
                  const error = new Error('down');
                  error.name = 'MongoServerError';
                  throw error;
                },
              }),
            },
          } as never,
          categories,
          offers,
          policies,
          sources,
          states,
          commands,
          writeCommands,
          cleanups,
          registries,
        ),
    }));

    describe('the service transaction rolls back', () => {
      beforeEach(() => seed('ready', 2));

      it('a view write after withIntegrityMutation fences leaves write_epoch unchanged', async () => {
        let code: number | undefined;
        try {
          await service().withIntegrityMutation(async (session) => {
            await connection.collection(VIEW).insertOne({ n: 1 }, { session });
          });
        } catch (error) {
          code = storeCode(error);
        }
        expect(typeof code).toBe('number');
        expect(await epoch()).toBe(0);
      });

      it('a caller-owned transaction that fails after fenceReady leaves write_epoch unchanged', async () => {
        let code: number | undefined;
        const session = await connection.startSession();
        try {
          await session.withTransaction(async () => {
            await service().fenceReady(session);
            await connection.collection(VIEW).insertOne({ n: 1 }, { session });
          });
        } catch (error) {
          code = storeCode(error);
        } finally {
          await session.endSession();
        }
        expect(typeof code).toBe('number');
        expect(await epoch()).toBe(0);
      });
    });
  },
);
