import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import { CategoryIntegrityService } from './category-integrity.service';
import type { UpsertPolicyDto } from './dto/upsert-policy.dto';
import { PolicyController } from './policy.controller';
import { MongoPolicyAdapter } from './policy.mongo.adapter';
import { PolicyService } from './policy.service';
import { MongoPolicyIntegrityFenceAdapter } from './policy-integrity-fence.mongo.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  PolicyIntegrityFenceService,
} from './policy-integrity-fence.service';
import { MongoPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.mongo.adapter';
import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import { MongoPolicyMediaCleanupAdapter } from './policy-media-cleanup.mongo.adapter';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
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
 * #6462 Part 11, the money rules on a real replica set. `PolicyController`
 * hands `PolicyService.upsert` the token of the category revision fence's run
 * (`withPolicyContentMutationWithTx`), so the policy write, the revision
 * bump and the integrity epoch commit together or not at all:
 * - the enforced upsert commits all three, once;
 * - a failure after the writer inside the run (the transaction port throws
 *   after `fn` resolved) commits none of them, on a create and on an update;
 * - a writer that throws after `policy.upsert(dto, tx)` commits none of them;
 * - the upsert's reads run in the run's transaction;
 * - a duplicate key on the policy write ends the run after one attempt with
 *   `DuplicateKeyError`, instead of the driver running it again for 120 s;
 * - before activation the legacy upsert writes outside any transaction.
 * RED: with the controller or the service passing `null` where it has the
 * token, the policy write commits outside the run and the rollback cases fail.
 */

const T0 = new Date('2026-11-20T05:00:00.000Z');

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462b1000000000000${String(100000 + serial).padStart(6, '0')}`,
  );
}

const STATE_ID = oid(1);
const TRAVEL_ID = oid(11);
const FOOD_ID = oid(12);
const POLICY_ID = oid(41);
const HOLDER_ID = oid(42);
const HELD_TEMPLATE_INDEX = 'money_held_terms_template';

type Row = Record<string, unknown>;

function category(id: Types.ObjectId, fields: Row): Row {
  return {
    _id: id,
    lifecycle_status: 'active',
    revision: 1,
    createdAt: T0,
    updatedAt: T0,
    ...fields,
  };
}

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
});
const FOOD = category(FOOD_ID, {
  name: 'Food',
  name_normalized: 'food',
  revision: 2,
});

const TERMS = {
  primary_locale: 'en',
  translations: { en: 'Cashback lands within 48 hours.' },
};
const BANNER = {
  primary_locale: 'en',
  translations: { en: 'Up to 8% back.' },
};

const STORED_POLICY: Row = {
  _id: POLICY_ID,
  category_id: TRAVEL_ID,
  terms: { primary_locale: 'th', translations: { th: 'Stored terms' } },
  createdAt: T0,
  updatedAt: T0,
  __v: 0,
};

/** The transaction port the fence runs on, throwing after `fn` resolved. */
class FailsAfterTheWriter extends TransactionPort {
  constructor(private readonly inner: TransactionPort) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    return this.inner.run(async (tx) => {
      await fn(tx);
      throw new Error('the run fails after the writer');
    });
  }
}

/** The transaction port the fence runs on, counting the attempts of `fn`. */
class CountsAttempts extends TransactionPort {
  attempts = 0;

  constructor(private readonly inner: TransactionPort) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    return this.inner.run(async (tx) => {
      this.attempts += 1;
      return fn(tx);
    });
  }
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'the policy upsert in the category revision fence, on a real replica set (#6462 Part 11)',
  () => {
    jest.setTimeout(120_000);
    const database = `policy_upsert_money_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    let policies: Model<Policy>;
    let sources: Model<PolicyCategorySource>;
    let states: Model<PolicyIntegrityState>;
    let lifecycles: Model<PolicyLifecycleCommand>;
    let writeCommands: Model<PolicyMediaWriteCommand>;
    let cleanups: Model<PolicyMediaCleanup>;
    let registries: Model<PolicyMediaAssetRegistry>;
    let fence: PolicyIntegrityFenceService;

    /** `CategoryIntegrityService` on its real adapters and `transactions`. */
    function makeIntegrity(
      transactions: TransactionPort = new MongoTransactionAdapter(connection),
    ): CategoryIntegrityService {
      const registryAdapter = new MongoPolicyMediaAssetRegistryAdapter(
        registries,
        categories,
        offers,
        brands,
      );
      const registry = new PolicyMediaAssetRegistryService(
        registryAdapter,
        registryAdapter,
      );
      const cleanupAdapter = new MongoPolicyMediaCleanupAdapter(
        cleanups,
        lifecycles,
        writeCommands,
      );
      // No method here reaches a media object.
      const cleanup = new PolicyMediaCleanupService(
        undefined,
        registry,
        fence,
        cleanupAdapter,
        cleanupAdapter,
      );
      const integrityStore = new MongoCategoryIntegrityAdapter(
        categories,
        offers,
        sources,
        states,
        policies,
        lifecycles,
      );
      return new CategoryIntegrityService(
        cleanup,
        registry,
        fence,
        integrityStore,
        integrityStore,
        transactions,
      );
    }

    const makePolicy = () =>
      new PolicyService(new MongoPolicyAdapter(policies, categories));

    /** The controller as production builds it; `upsert` reads no aggregate. */
    const makeController = (integrity: CategoryIntegrityService) =>
      new PolicyController(makePolicy(), undefined, integrity);

    async function seed(rows: { policies?: Row[]; latch?: boolean } = {}) {
      await Promise.all(
        [
          categories,
          offers,
          sources,
          policies,
          registries,
          cleanups,
          lifecycles,
          writeCommands,
          states,
        ].map((model) => model.collection.deleteMany({})),
      );
      if (await policies.collection.indexExists(HELD_TEMPLATE_INDEX)) {
        await policies.collection.dropIndex(HELD_TEMPLATE_INDEX);
      }
      if (rows.latch ?? true) {
        await states.collection.insertOne({
          _id: STATE_ID,
          key: 'category-integrity',
          status: 'ready',
          migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
          write_epoch: 0,
          createdAt: T0,
          updatedAt: T0,
        });
      }
      await categories.collection.insertMany([TRAVEL, FOOD]);
      for (const row of rows.policies ?? []) {
        await policies.collection.insertOne(row);
      }
    }

    const side = (name: string) => connection.collection(name);
    const epoch = async () =>
      (await side('policy_integrity_states').findOne({ _id: STATE_ID }))
        ?.write_epoch;
    const rowsOf = (name: string, filter: Row = {}) =>
      side(name).find(filter).sort({ _id: 1 }).toArray();
    /** Every row the fence's run may touch, to compare before and after. */
    async function snapshot() {
      return {
        categories: await rowsOf('categories'),
        policies: await rowsOf('policies'),
        epoch: await epoch(),
      };
    }

    const createDto = (fields: Partial<UpsertPolicyDto> = {}) => ({
      category_id: TRAVEL_ID.toHexString(),
      terms: TERMS,
      ...fields,
    });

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
      brands = connection.model(Brand.name, BrandSchema);
      policies = connection.model(Policy.name, PolicySchema);
      sources = connection.model(
        PolicyCategorySource.name,
        PolicyCategorySourceSchema,
      );
      states = connection.model(
        PolicyIntegrityState.name,
        PolicyIntegrityStateSchema,
      );
      lifecycles = connection.model(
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
      for (const model of [
        categories,
        offers,
        brands,
        policies,
        sources,
        states,
        lifecycles,
        writeCommands,
        cleanups,
        registries,
      ]) {
        await model.createCollection();
        await model.createIndexes();
      }
      await seed();
      const fenceAdapter = new MongoPolicyIntegrityFenceAdapter(
        connection,
        categories,
        offers,
        policies,
        sources,
        states,
        lifecycles,
        writeCommands,
        cleanups,
        registries,
      );
      fence = new PolicyIntegrityFenceService(
        fenceAdapter,
        fenceAdapter,
        new MongoTransactionAdapter(connection),
      );
      await fence.assertReady();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('the enforced upsert, through PolicyController, commits the policy with the revision bump and one epoch', async () => {
      await seed();

      const row = await makeController(makeIntegrity()).upsert(createDto());

      expect(row).toEqual(
        expect.objectContaining({
          category_id: TRAVEL_ID.toHexString(),
          terms: TERMS,
        }),
      );
      expect(await rowsOf('policies')).toEqual([
        expect.objectContaining({ category_id: TRAVEL_ID, terms: TERMS }),
      ]);
      expect(await rowsOf('categories', { _id: TRAVEL_ID })).toEqual([
        expect.objectContaining({ revision: 4 }),
      ]);
      expect(await epoch()).toBe(1);
    });

    it('a failure after the writer inside the fence run commits nothing: no row on a create, the stored row on an update, and the revision and the epoch stay', async () => {
      for (const stored of [[], [STORED_POLICY]]) {
        await seed({ policies: stored });
        const before = await snapshot();
        const controller = makeController(
          makeIntegrity(
            new FailsAfterTheWriter(new MongoTransactionAdapter(connection)),
          ),
        );

        await expect(
          controller.upsert(createDto({ banner: BANNER })),
        ).rejects.toThrow('the run fails after the writer');
        expect(await snapshot()).toEqual(before);
      }
    });

    it('a writer that throws after policy.upsert(dto, tx) inside withPolicyContentMutationWithTx commits nothing, on a create and on an update', async () => {
      for (const stored of [[], [STORED_POLICY]]) {
        await seed({ policies: stored });
        const before = await snapshot();
        const policy = makePolicy();

        await expect(
          makeIntegrity().withPolicyContentMutationWithTx(
            TRAVEL_ID.toHexString(),
            async (tx) => {
              await policy.upsert(createDto({ banner: BANNER }), tx);
              throw new Error('boom');
            },
          ),
        ).rejects.toThrow('boom');
        expect(await snapshot()).toEqual(before);
      }
    });

    it("the upsert's reads run in the run's transaction: a second upsert sees the first one's row, and a category stored earlier in the run is active", async () => {
      await seed();
      const policy = makePolicy();

      await makeIntegrity().withPolicyContentMutationWithTx(
        TRAVEL_ID.toHexString(),
        async (tx) => {
          await policy.upsert(createDto(), tx);
          // Banner-only: allowed only on a policy the token can see.
          return policy.upsert(
            { category_id: TRAVEL_ID.toHexString(), banner: BANNER },
            tx,
          );
        },
      );
      expect(await rowsOf('policies')).toEqual([
        expect.objectContaining({ banner: BANNER, terms: TERMS }),
      ]);

      const freshId = oid(13);
      await new MongoTransactionAdapter(connection).run(async (tx) => {
        await side('categories').insertOne(
          category(freshId, { name: 'Fresh', name_normalized: 'fresh' }),
          { session: mongoSessionOf(tx) },
        );
        return policy.upsert(
          { category_id: freshId.toHexString(), terms: TERMS },
          tx,
        );
      });
      expect(await rowsOf('policies', { category_id: freshId })).toHaveLength(
        1,
      );
    });

    it("a duplicate key on the policy write ends the fence's run after one attempt with DuplicateKeyError, well inside the driver's two minutes, and commits nothing", async () => {
      await seed({
        policies: [
          {
            _id: HOLDER_ID,
            category_id: FOOD_ID,
            terms: { ...TERMS, template_id: 'held' },
            createdAt: T0,
            updatedAt: T0,
          },
        ],
      });
      await policies.collection.createIndex(
        { 'terms.template_id': 1 },
        {
          name: HELD_TEMPLATE_INDEX,
          unique: true,
          partialFilterExpression: { 'terms.template_id': { $exists: true } },
        },
      );
      const before = await snapshot();
      const counted = new CountsAttempts(
        new MongoTransactionAdapter(connection),
      );
      const startedAt = Date.now();

      const error = await makeController(makeIntegrity(counted))
        .upsert(createDto({ terms: { ...TERMS, template_id: 'held' } }))
        .catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(DuplicateKeyError);
      expect((error as DuplicateKeyError).cause).toMatchObject({
        code: 11000,
        keyPattern: { 'terms.template_id': 1 },
      });
      expect(counted.attempts).toBe(1);
      expect(Date.now() - startedAt).toBeLessThan(10_000);
      expect(await snapshot()).toEqual(before);
    });

    it('before activation, the legacy upsert writes outside any transaction: no session, no revision bump', async () => {
      await seed({ latch: false });
      const startSession = jest.spyOn(connection, 'startSession');

      await makeController(makeIntegrity()).upsert(createDto());

      expect(startSession).not.toHaveBeenCalled();
      expect(await rowsOf('policies')).toEqual([
        expect.objectContaining({ category_id: TRAVEL_ID, terms: TERMS }),
      ]);
      expect(await rowsOf('categories', { _id: TRAVEL_ID })).toEqual([
        expect.objectContaining({ revision: 3 }),
      ]);
    });
  },
);
