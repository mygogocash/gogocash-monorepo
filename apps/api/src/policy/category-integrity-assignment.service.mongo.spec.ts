import { ConflictException, HttpException } from '@nestjs/common';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import {
  CategoryIntegrityService,
  type CategoryAssignment,
} from './category-integrity.service';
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
 * #6462 Part 9, the money rules on a real replica set, for the three
 * transactions this Part moves onto `TransactionPort.run`
 * (`withPolicyCategoryAssignment`, `withPolicyContentMutation`,
 * `withInvolveCategoryAssignment`) and the two `withIntegrityMutation`
 * delegations (`withIntegrityMutation` itself, and a blank Involve category):
 *   - Rollback: each write refused by the store in turn, and a caller's
 *     writer that fails after its own write, leave nothing of the run
 *     committed: no revision touch, alias, tombstone, category, writer row
 *     or integrity epoch.
 *   - A duplicate key the caller's writer, or the service's own write, meets
 *     reaches the session-era caller as the store threw it, and nothing
 *     commits.
 *   - Two callers at once give one outcome: each opener against itself and
 *     against another that bumps the same category's revision, held where
 *     they open their transaction (or, for the content mutation, after its
 *     revision read, which runs before its transaction) until both are
 *     there, then released.
 * These tests were written and run against main's service first.
 */
const T0 = new Date('2026-11-20T05:00:00.000Z');
const CATEGORIES = 'categories';
const SOURCES = 'policy_category_sources';
const OFFERS = 'offers';
const POLICIES = 'policies';

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462900000000000000${String(80000 + serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const TRAVEL_ID = oid(11);
const FOOD_ID = oid(12);
const GADGETS_ID = oid(13);
const TOYS_ID = oid(14);
const RETIRED_ID = oid(15);
const LEGACY_NAME_ID = oid(16);
const OFFER_A = oid(21);
const OFFER_B = oid(22);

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

function alias(
  serial: number,
  categoryId: Types.ObjectId,
  source: 'policy-admin' | 'involve' | 'legacy',
  sourceKey: string,
  fields: Row = {},
): Row {
  return {
    _id: oid(serial),
    category_id: categoryId,
    source,
    source_key: sourceKey,
    request_key: `money-source-${serial}`,
    active: true,
    tombstoned: false,
    revision: 1,
    createdAt: T0,
    updatedAt: T0,
    ...fields,
  };
}

function offer(id: Types.ObjectId): Row {
  return {
    _id: id,
    source: 'money',
    offer_id: `money-offer-${id.toHexString()}`,
    name: 'Money offer',
    categories: 'Food',
    createdAt: T0,
    updatedAt: T0,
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
const GADGETS = category(GADGETS_ID, {
  name: 'Gadgets',
  name_normalized: 'gadgets',
  revision: 5,
});
const TOYS = category(TOYS_ID, {
  name: 'Toys',
  name_normalized: 'toys',
  lifecycle_status: 'retired',
  revision: 2,
});
const RETIRED = category(RETIRED_ID, {
  name: 'Retired',
  name_normalized: 'retired',
  lifecycle_status: 'retired',
  revision: 4,
});

/** Rejects after `ms` if `promise` has not settled: a stuck race fails, it does not hang. */
function within<T>(promise: Promise<T>, what: string, ms = 20_000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`timed out waiting for ${what}`)),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

type QueryLike = { exec: (...args: unknown[]) => Promise<unknown> };

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'category integrity assignment transactions on a real replica set (#6462 Part 9)',
  () => {
    jest.setTimeout(120_000);
    const database = `category_assignment_money_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let sideConnection: Connection;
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

    /** The service on its real adapters. */
    function makeService(): CategoryIntegrityService {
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
        {} as never,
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
      );
      return new CategoryIntegrityService(
        connection,
        categories,
        policies as never,
        sources as never,
        lifecycles as never,
        cleanup,
        registry,
        fence,
        integrityStore,
        integrityStore,
        new MongoTransactionAdapter(connection),
      );
    }

    async function setValidator(
      collection: string,
      validator: Record<string, unknown>,
    ): Promise<void> {
      await sideConnection.db!.command({
        collMod: collection,
        validator,
        validationLevel: 'strict',
        validationAction: 'error',
      });
    }

    async function clearValidators(): Promise<void> {
      for (const collection of [CATEGORIES, SOURCES, OFFERS, POLICIES]) {
        await sideConnection.db!.command({
          collMod: collection,
          validator: {},
        });
      }
    }

    async function seed(
      rows: { categories?: Row[]; sources?: Row[]; policies?: Row[] } = {},
    ): Promise<void> {
      await clearValidators();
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
      await states.collection.insertOne({
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
        write_epoch: 0,
        createdAt: T0,
        updatedAt: T0,
      });
      for (const row of rows.categories ?? []) {
        await categories.collection.insertOne(row);
      }
      for (const row of rows.sources ?? []) {
        await sources.collection.insertOne(row);
      }
      for (const row of rows.policies ?? []) {
        await policies.collection.insertOne(row);
      }
      await offers.collection.insertMany([offer(OFFER_A), offer(OFFER_B)]);
    }

    /** The rows every test seeds unless it says otherwise. */
    function baseRows() {
      return {
        categories: [TRAVEL, FOOD, GADGETS, TOYS, RETIRED],
        sources: [
          alias(31, TRAVEL_ID, 'legacy', 'travel deals'),
          alias(32, FOOD_ID, 'legacy', 'food'),
          alias(33, GADGETS_ID, 'involve', 'gadgets'),
          alias(34, RETIRED_ID, 'involve', 'retired picks'),
          alias(35, TOYS_ID, 'legacy', 'toys'),
          alias(36, oid(17), 'legacy', 'old deals', {
            active: false,
            tombstoned: true,
          }),
        ],
        policies: [
          {
            _id: oid(41),
            category_id: FOOD_ID,
            locale: 'th',
            createdAt: T0,
            updatedAt: T0,
          },
        ],
      };
    }

    const side = (name: string) => sideConnection.collection(name);
    const epoch = async () =>
      (await side('policy_integrity_states').findOne({ _id: STATE_ID }))
        ?.write_epoch;
    const rowsOf = (name: string, filter: Row = {}) =>
      side(name).find(filter).sort({ _id: 1 }).toArray();
    /** Every row a run may touch, to compare before and after. */
    async function snapshot() {
      return {
        categories: await rowsOf(CATEGORIES),
        sources: await rowsOf(SOURCES),
        offers: await rowsOf(OFFERS),
        policies: await rowsOf(POLICIES),
        epoch: await epoch(),
      };
    }

    type WriterPlan = {
      /** After its write, the writer throws its own 409. */
      refuses?: boolean;
      /** After its write, the writer inserts an alias whose key is taken. */
      duplicate?: boolean;
      /** The offer it writes. */
      offerId?: Types.ObjectId;
    };

    /** The caller's writer: writes the assignment onto an offer, in its session. */
    function assignmentWriter(plan: WriterPlan = {}) {
      const calls: Array<{ assignment: CategoryAssignment; inRun: boolean }> =
        [];
      const writer = async (
        assignment: CategoryAssignment,
        session?: ClientSession,
      ): Promise<unknown> => {
        calls.push({
          assignment,
          inRun: Boolean(session?.inTransaction()),
        });
        await offers.collection.updateOne(
          { _id: plan.offerId ?? OFFER_A },
          { $set: { assignment, written: true } },
          session ? { session } : {},
        );
        if (plan.duplicate) {
          await sources.collection.insertOne(
            {
              category_id: TRAVEL_ID,
              source: 'legacy',
              source_key: 'travel deals',
              request_key: 'the writer collides',
            },
            session ? { session } : {},
          );
        }
        if (plan.refuses) throw new ConflictException('the writer refuses');
        return { written: assignment };
      };
      return Object.assign(writer, { calls });
    }

    /** The policy writer `PolicyController.upsert` hands over. */
    function policyWriter(
      plan: WriterPlan & { categoryId?: Types.ObjectId } = {},
    ) {
      const calls: Array<{ inRun: boolean }> = [];
      /** The revision of the fenced category, as each attempt's own run sees it. */
      const revisionsInRun: unknown[] = [];
      const writer = async (session: ClientSession): Promise<unknown> => {
        calls.push({ inRun: Boolean(session?.inTransaction()) });
        if (plan.categoryId) {
          revisionsInRun.push(
            (
              await categories.collection.findOne(
                { _id: plan.categoryId },
                { session },
              )
            )?.revision,
          );
        }
        await policies.collection.updateOne(
          { category_id: TRAVEL_ID },
          { $set: { locale: 'th', content: { th: 'money policy' } } },
          { upsert: true, session },
        );
        if (plan.duplicate) {
          await policies.collection.insertOne(
            { category_id: FOOD_ID, locale: 'th' },
            { session },
          );
        }
        if (plan.refuses) throw new ConflictException('the writer refuses');
        return { saved: 'policy' };
      };
      return Object.assign(writer, { calls, revisionsInRun });
    }

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      sideConnection = await mongoose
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
      await Promise.all(
        [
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
        ].map(async (model) => {
          await model.createCollection();
          await model.createIndexes();
        }),
      );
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
      await sideConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The store's own duplicate, as the session-era caller reads it. */
    function expectStoreDuplicate(
      error: unknown,
      keyPattern: Record<string, number>,
    ): void {
      expect(error).toMatchObject({ code: 11000, keyPattern });
      expect((error as Error).name).toBe('MongoServerError');
    }

    describe('withPolicyCategoryAssignment rolls back as one transaction (site :629)', () => {
      // TRAVEL is mapped and "Food" is the raw category: the run touches
      // TRAVEL (3 to 4), then FOOD through its retained alias (2 to 3), then
      // the writer writes the offer.
      const assign = (writer: ReturnType<typeof assignmentWriter>) =>
        makeService().withPolicyCategoryAssignment(
          String(TRAVEL_ID),
          'Food',
          writer,
        );

      it('the mapped touch refused by the store writes nothing', async () => {
        await seed(baseRows());
        await setValidator(CATEGORIES, { revision: { $ne: 4 } });
        const before = await snapshot();
        const writer = assignmentWriter();

        await expect(assign(writer)).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([]);
      });

      it('the raw-category touch refused after the mapped touch leaves the mapped category and the epoch unchanged', async () => {
        await seed(baseRows());
        await setValidator(CATEGORIES, {
          $or: [{ _id: { $ne: FOOD_ID } }, { revision: { $ne: 3 } }],
        });
        const before = await snapshot();
        const writer = assignmentWriter();

        await expect(assign(writer)).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([]);
      });

      it("the writer's write refused after both touches leaves both categories and the epoch unchanged", async () => {
        await seed(baseRows());
        await setValidator(OFFERS, { written: { $ne: true } });
        const before = await snapshot();
        const writer = assignmentWriter();

        await expect(assign(writer)).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toHaveLength(1);
      });

      it('a writer that fails after its write leaves nothing committed', async () => {
        await seed(baseRows());
        const before = await snapshot();
        const writer = assignmentWriter({ refuses: true });

        await expect(assign(writer)).rejects.toThrow('the writer refuses');

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([
          {
            assignment: {
              policy_category_id: String(TRAVEL_ID),
              categories_normalized: 'food',
            },
            inRun: true,
          },
        ]);
      });

      it('the raw-category loader reads in the run, and a writer that fails after it leaves nothing committed', async () => {
        await seed(baseRows());
        const before = await snapshot();
        const writer = assignmentWriter({ refuses: true });
        const loaded: boolean[] = [];

        await expect(
          makeService().withPolicyCategoryAssignment(
            '',
            async (session: ClientSession) => {
              loaded.push(session.inTransaction());
              const row = await offers.collection.findOne(
                { _id: OFFER_A },
                { session },
              );
              return row?.categories;
            },
            writer,
          ),
        ).rejects.toThrow('the writer refuses');

        expect(await snapshot()).toEqual(before);
        expect(loaded).toEqual([true]);
        expect(writer.calls).toEqual([
          {
            assignment: {
              unset_policy_category_id: true,
              categories_normalized: 'food',
            },
            inRun: true,
          },
        ]);
      });

      it("the writer's raw duplicate reaches the caller as the store threw it, and nothing commits", async () => {
        await seed(baseRows());
        const before = await snapshot();

        const error = await assign(assignmentWriter({ duplicate: true })).catch(
          (reason: unknown) => reason,
        );

        expectStoreDuplicate(error, { source: 1, source_key: 1 });
        expect(await snapshot()).toEqual(before);
      });

      it("commits both touches, the writer's write and one epoch together", async () => {
        await seed(baseRows());

        await expect(assign(assignmentWriter())).resolves.toEqual({
          written: {
            policy_category_id: String(TRAVEL_ID),
            categories_normalized: 'food',
          },
        });

        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(CATEGORIES, { _id: FOOD_ID })).toEqual([
          expect.objectContaining({ revision: 3 }),
        ]);
        expect(await rowsOf(OFFERS, { _id: OFFER_A })).toEqual([
          expect.objectContaining({ written: true }),
        ]);
        expect(await epoch()).toBe(1);
      });

      it('the bypass runs the writer with no session and opens no transaction', async () => {
        await seed(baseRows());
        const writer = assignmentWriter();
        const startSession = jest.spyOn(connection, 'startSession');

        await makeService().withPolicyCategoryAssignment(
          'custom',
          '   ',
          writer,
        );

        expect(startSession).not.toHaveBeenCalled();
        expect(writer.calls).toEqual([
          {
            assignment: {
              policy_category_id: 'custom',
              categories_normalized: null,
            },
            inRun: false,
          },
        ]);
        expect(await epoch()).toBe(0);
      });
    });

    describe('withPolicyContentMutation rolls back as one transaction (site :849)', () => {
      const mutate = (writer: ReturnType<typeof policyWriter>) =>
        makeService().withPolicyContentMutation(String(TRAVEL_ID), writer);

      it('the compare-and-set refused by the store writes nothing', async () => {
        await seed(baseRows());
        await setValidator(CATEGORIES, { revision: { $ne: 4 } });
        const before = await snapshot();
        const writer = policyWriter();

        await expect(mutate(writer)).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([]);
      });

      it("the writer's write refused after the compare-and-set leaves the category and the epoch unchanged", async () => {
        await seed(baseRows());
        await setValidator(POLICIES, {
          'content.th': { $ne: 'money policy' },
        });
        const before = await snapshot();
        const writer = policyWriter();

        await expect(mutate(writer)).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([{ inRun: true }]);
      });

      it('a writer that fails after its write leaves nothing committed', async () => {
        await seed(baseRows());
        const before = await snapshot();
        const writer = policyWriter({ refuses: true });

        await expect(mutate(writer)).rejects.toThrow('the writer refuses');

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([{ inRun: true }]);
      });

      it("the writer's raw duplicate reaches the caller as the store threw it, and nothing commits", async () => {
        await seed(baseRows());
        const before = await snapshot();

        const error = await mutate(policyWriter({ duplicate: true })).catch(
          (reason: unknown) => reason,
        );

        expectStoreDuplicate(error, { category_id: 1 });
        expect(await snapshot()).toEqual(before);
      });

      it("commits the compare-and-set, the writer's write and one epoch together", async () => {
        await seed(baseRows());

        await expect(mutate(policyWriter())).resolves.toEqual({
          saved: 'policy',
        });

        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(POLICIES, { category_id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ content: { th: 'money policy' } }),
        ]);
        expect(await epoch()).toBe(1);
      });
    });

    describe('withInvolveCategoryAssignment rolls back as one transaction (site :901)', () => {
      const involve = (
        raw: unknown,
        writer: ReturnType<typeof assignmentWriter>,
      ) => makeService().withInvolveCategoryAssignment(raw, writer);

      it('the category create refused by the store writes nothing', async () => {
        await seed(baseRows());
        await setValidator(CATEGORIES, {
          name_normalized: { $ne: 'new arrivals' },
        });
        const before = await snapshot();
        const writer = assignmentWriter();

        await expect(involve('New Arrivals', writer)).rejects.toMatchObject({
          code: 121,
        });

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([]);
      });

      it('the involve alias refused after the create leaves no category and the epoch unchanged', async () => {
        await seed(baseRows());
        await setValidator(SOURCES, { source_key: { $ne: 'new arrivals' } });
        const before = await snapshot();
        const writer = assignmentWriter();

        await expect(involve('New Arrivals', writer)).rejects.toMatchObject({
          code: 121,
        });

        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([]);
      });

      it.each([
        ['a new category, its alias', 'New Arrivals', 'new arrivals'],
        ['the touch and the alias of an existing category', 'Food', 'food'],
        ['the touch of a retained alias', 'Gadgets', 'gadgets'],
        [
          "the tombstones of a retired category's aliases",
          'Retired Picks',
          null,
        ],
        ['the tombstone of a retired category', 'Toys', null],
        ['nothing but the epoch, on a tombstoned key', 'Old Deals', null],
      ])(
        'a writer that fails after %s leaves nothing committed',
        async (_what, raw, normalized) => {
          await seed({
            ...baseRows(),
            // "Food" reaches its category by name, with no retained alias.
            sources: baseRows().sources.filter(
              (row) => row.source_key !== 'food' && row.source_key !== 'toys',
            ),
          });
          const before = await snapshot();
          const writer = assignmentWriter({ refuses: true });

          await expect(involve(raw, writer)).rejects.toThrow(
            'the writer refuses',
          );

          expect(await snapshot()).toEqual(before);
          expect(writer.calls).toEqual([
            {
              assignment: { categories_normalized: normalized },
              inRun: true,
            },
          ]);
        },
      );

      it('the alias tombstones refused by the store write nothing', async () => {
        await seed(baseRows());
        await setValidator(SOURCES, { tombstoned: { $ne: true } });
        const before = await snapshot();

        await expect(
          involve('Retired Picks', assignmentWriter()),
        ).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it("the service's own duplicate, a legacy row holding the display name, reaches the caller as the store threw it", async () => {
        await seed({
          ...baseRows(),
          categories: [
            ...baseRows().categories,
            { _id: LEGACY_NAME_ID, name: 'Legacy Picks' },
          ],
        });
        const before = await snapshot();
        const writer = assignmentWriter();

        const error = await involve('Legacy Picks', writer).catch(
          (reason: unknown) => reason,
        );

        expectStoreDuplicate(error, { name: 1 });
        expect(await snapshot()).toEqual(before);
        expect(writer.calls).toEqual([]);
      });

      it("the writer's raw duplicate reaches the caller as the store threw it, and nothing commits", async () => {
        await seed(baseRows());
        const before = await snapshot();

        const error = await involve(
          'New Arrivals',
          assignmentWriter({ duplicate: true }),
        ).catch((reason: unknown) => reason);

        expectStoreDuplicate(error, { source: 1, source_key: 1 });
        expect(await snapshot()).toEqual(before);
      });

      it("commits the create, the alias, the writer's write and one epoch together", async () => {
        await seed(baseRows());

        await expect(
          involve('New Arrivals', assignmentWriter()),
        ).resolves.toEqual({
          written: { categories_normalized: 'new arrivals' },
        });

        const [created] = await rowsOf(CATEGORIES, {
          name_normalized: 'new arrivals',
        });
        expect(created).toMatchObject({
          name: 'New Arrivals',
          lifecycle_status: 'active',
          revision: 1,
        });
        expect(await rowsOf(SOURCES, { source_key: 'new arrivals' })).toEqual([
          expect.objectContaining({
            category_id: created._id,
            source: 'involve',
            active: true,
            tombstoned: false,
          }),
        ]);
        expect(await epoch()).toBe(1);
      });
    });

    describe('the withIntegrityMutation delegations roll back (sites :733 and :896)', () => {
      it.each([
        [
          'withIntegrityMutation',
          (writer: ReturnType<typeof assignmentWriter>) =>
            makeService().withIntegrityMutation((session) =>
              writer({ categories_normalized: null }, session),
            ),
        ],
        [
          'withInvolveCategoryAssignment with a blank category',
          (writer: ReturnType<typeof assignmentWriter>) =>
            makeService().withInvolveCategoryAssignment('   ', writer),
        ],
      ])(
        '%s: a writer that fails after its write leaves the write and the epoch unchanged',
        async (_name, run) => {
          await seed(baseRows());
          const before = await snapshot();
          const writer = assignmentWriter({ refuses: true });

          await expect(run(writer)).rejects.toThrow('the writer refuses');

          expect(await snapshot()).toEqual(before);
          expect(writer.calls).toEqual([
            { assignment: { categories_normalized: null }, inRun: true },
          ]);
        },
      );

      it.each([
        [
          'withIntegrityMutation',
          (writer: ReturnType<typeof assignmentWriter>) =>
            makeService().withIntegrityMutation((session) =>
              writer({ categories_normalized: null }, session),
            ),
        ],
        [
          'withInvolveCategoryAssignment with a blank category',
          (writer: ReturnType<typeof assignmentWriter>) =>
            makeService().withInvolveCategoryAssignment('', writer),
        ],
      ])(
        "%s: the writer's raw duplicate reaches the caller as the store threw it",
        async (_name, run) => {
          await seed(baseRows());
          const before = await snapshot();

          const error = await run(assignmentWriter({ duplicate: true })).catch(
            (reason: unknown) => reason,
          );

          expectStoreDuplicate(error, { source: 1, source_key: 1 });
          expect(await snapshot()).toEqual(before);
        },
      );

      it('withIntegrityMutation commits the write and one epoch together', async () => {
        await seed(baseRows());
        const writer = assignmentWriter();

        await makeService().withIntegrityMutation((session) =>
          writer({ categories_normalized: null }, session),
        );

        expect(await rowsOf(OFFERS, { _id: OFFER_A })).toEqual([
          expect.objectContaining({ written: true }),
        ]);
        expect(await epoch()).toBe(1);
      });
    });

    describe('the token-native methods (#6462 Part 9)', () => {
      /** A writer that speaks the token: it writes through the run's session. */
      function tokenWriter(plan: WriterPlan = {}) {
        const calls: Array<{ assignment?: unknown; inRun: boolean }> = [];
        const writer = async (
          assignment: CategoryAssignment | undefined,
          tx?: TransactionToken,
        ): Promise<unknown> => {
          const session = tx ? mongoSessionOf(tx) : undefined;
          calls.push({ assignment, inRun: Boolean(session?.inTransaction()) });
          await offers.collection.updateOne(
            { _id: plan.offerId ?? OFFER_A },
            { $set: { assignment, written: true } },
            session ? { session } : {},
          );
          if (plan.duplicate) {
            await sources.collection.insertOne(
              {
                category_id: TRAVEL_ID,
                source: 'legacy',
                source_key: 'travel deals',
                request_key: 'the writer collides',
              },
              session ? { session } : {},
            );
          }
          if (plan.refuses) throw new ConflictException('the writer refuses');
          return { written: assignment };
        };
        return Object.assign(writer, { calls });
      }

      it("withPolicyCategoryAssignmentWithTx: the loader and the writer get the run's token, and a writer that fails after its write leaves nothing committed", async () => {
        await seed(baseRows());
        const before = await snapshot();
        const writer = tokenWriter({ refuses: true });
        const loaded: boolean[] = [];

        await expect(
          makeService().withPolicyCategoryAssignmentWithTx(
            String(TRAVEL_ID),
            async (tx: TransactionToken) => {
              const session = mongoSessionOf(tx);
              loaded.push(session.inTransaction());
              return (
                await offers.collection.findOne({ _id: OFFER_A }, { session })
              )?.categories;
            },
            writer,
          ),
        ).rejects.toThrow('the writer refuses');

        expect(await snapshot()).toEqual(before);
        expect(loaded).toEqual([true]);
        expect(writer.calls).toEqual([
          {
            assignment: {
              policy_category_id: String(TRAVEL_ID),
              categories_normalized: 'food',
            },
            inRun: true,
          },
        ]);
      });

      it('withPolicyCategoryAssignmentWithTx: a duplicate reaches a token-native caller as DuplicateKeyError, and nothing commits', async () => {
        await seed(baseRows());
        const before = await snapshot();

        const caught = await makeService()
          .withPolicyCategoryAssignmentWithTx(
            String(TRAVEL_ID),
            'Food',
            tokenWriter({ duplicate: true }),
          )
          .catch((error: unknown) => error);

        expect(await snapshot()).toEqual(before);
        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expectStoreDuplicate((caught as DuplicateKeyError).cause, {
          source: 1,
          source_key: 1,
        });
      });

      it('withPolicyContentMutationWithTx: a writer that fails after its write leaves nothing committed, and one that succeeds commits with one epoch', async () => {
        await seed(baseRows());
        const before = await snapshot();
        const write = (refuses: boolean) => async (tx: TransactionToken) => {
          await policies.collection.updateOne(
            { category_id: TRAVEL_ID },
            { $set: { locale: 'th', content: { th: 'token policy' } } },
            { upsert: true, session: mongoSessionOf(tx) },
          );
          if (refuses) throw new ConflictException('the writer refuses');
          return 'saved';
        };

        await expect(
          makeService().withPolicyContentMutationWithTx(
            String(TRAVEL_ID),
            write(true),
          ),
        ).rejects.toThrow('the writer refuses');
        expect(await snapshot()).toEqual(before);

        await expect(
          makeService().withPolicyContentMutationWithTx(
            String(TRAVEL_ID),
            write(false),
          ),
        ).resolves.toBe('saved');
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(POLICIES, { category_id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ content: { th: 'token policy' } }),
        ]);
        expect(await epoch()).toBe(1);
      });

      it('withPolicyContentMutationWithTx: a duplicate reaches a token-native caller as DuplicateKeyError, and nothing commits', async () => {
        await seed(baseRows());
        const before = await snapshot();

        const caught = await makeService()
          .withPolicyContentMutationWithTx(String(TRAVEL_ID), async (tx) => {
            await policies.collection.insertOne(
              { category_id: FOOD_ID, locale: 'th' },
              { session: mongoSessionOf(tx) },
            );
          })
          .catch((error: unknown) => error);

        expect(await snapshot()).toEqual(before);
        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expectStoreDuplicate((caught as DuplicateKeyError).cause, {
          category_id: 1,
        });
      });

      it('withIntegrityMutationWithTx with policyCategoryAssignment inside it: the touches and the write commit with one epoch, or roll back together', async () => {
        await seed(baseRows());
        const before = await snapshot();
        const assignInRun = (refuses: boolean) =>
          makeService().withIntegrityMutationWithTx(async (tx) => {
            const assignment = await makeService().policyCategoryAssignment(
              String(TRAVEL_ID),
              'Food',
              tx,
            );
            await offers.collection.updateOne(
              { _id: OFFER_A },
              { $set: { assignment, written: true } },
              { session: mongoSessionOf(tx) },
            );
            if (refuses) throw new ConflictException('the caller refuses');
            return assignment;
          });

        await expect(assignInRun(true)).rejects.toThrow('the caller refuses');
        expect(await snapshot()).toEqual(before);

        await expect(assignInRun(false)).resolves.toEqual({
          policy_category_id: String(TRAVEL_ID),
          categories_normalized: 'food',
        });
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(CATEGORIES, { _id: FOOD_ID })).toEqual([
          expect.objectContaining({ revision: 3 }),
        ]);
        expect(await epoch()).toBe(1);
      });

      it("policyCategoryAssignmentInSession's touches roll back with the caller's own transaction", async () => {
        await seed(baseRows());
        const before = await snapshot();
        const session = await connection.startSession();
        try {
          await expect(
            session.withTransaction(async () => {
              await makeService().policyCategoryAssignmentInSession(
                String(TRAVEL_ID),
                'Food',
                session,
              );
              throw new ConflictException('the caller loses its own write');
            }),
          ).rejects.toThrow('the caller loses its own write');
        } finally {
          await session.endSession();
        }

        expect(await snapshot()).toEqual(before);
      });
    });

    describe('two callers at once give one outcome (#6462 Part 9)', () => {
      /**
       * A two-party barrier. Each caller waits where it is held until both
       * are there.
       */
      function holdBoth() {
        let arrived = 0;
        let open!: () => void;
        const allIn = new Promise<void>((resolve) => {
          open = resolve;
        });
        const arrive = async () => {
          arrived += 1;
          if (arrived === 2) open();
          await within(allIn, 'the other caller arriving');
        };
        return { arrive, arrived: () => arrived };
      }

      type Barrier = ReturnType<typeof holdBoth>;

      /** The first `count` transactions opened wait at the barrier before opening. */
      function holdRuns(barrier: Barrier, count: number): void {
        const startSession = connection.startSession.bind(connection) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        let held = 0;
        jest.spyOn(connection, 'startSession').mockImplementation((async (
          ...args: unknown[]
        ) => {
          if (held < count) {
            held += 1;
            await barrier.arrive();
          }
          return startSession(...args);
        }) as never);
      }

      /**
       * The first `count` revision reads of a content mutation (outside its
       * transaction) wait at the barrier after they answer.
       */
      function holdContentReads(barrier: Barrier, count: number): void {
        const original = categories.findOne.bind(categories) as (
          ...args: unknown[]
        ) => QueryLike;
        let held = 0;
        jest.spyOn(categories, 'findOne').mockImplementation(((
          ...args: unknown[]
        ) => {
          const query = original(...args);
          const [filter = {}] = args as [Row?];
          const isRevisionRead =
            JSON.stringify(Object.keys(filter)) ===
            JSON.stringify(['_id', 'lifecycle_status']);
          if (!isRevisionRead || held >= count) return query;
          held += 1;
          const exec = query.exec.bind(query);
          query.exec = async (...rest: unknown[]) => {
            const answer = await exec(...rest);
            await barrier.arrive();
            return answer;
          };
          return query;
        }) as never);
      }

      function outcome(settled: PromiseSettledResult<unknown>) {
        if (settled.status === 'fulfilled') return 'ok';
        const error = settled.reason;
        if (error instanceof HttpException) {
          const response = error.getResponse() as {
            code?: unknown;
            message?: unknown;
          };
          return `${error.getStatus()} ${String(
            response.code ?? response.message ?? error.message,
          )}`;
        }
        return `${(error as Error)?.name}: ${(error as Error)?.message}`;
      }

      const retireDto = (revision: number) => ({
        request_key: `money-race-retire-${revision}`,
        expected_revision: revision,
      });

      it('two content mutations of one category: one writes, the other answers 409', async () => {
        await seed(baseRows());
        const race = holdBoth();
        holdContentReads(race, 2);
        const writers = [policyWriter(), policyWriter()];

        const settled = await within(
          Promise.allSettled(
            writers.map((writer) =>
              makeService().withPolicyContentMutation(
                String(TRAVEL_ID),
                writer,
              ),
            ),
          ),
          'both content mutations',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome).sort()).toEqual([
          '409 POLICY_CATEGORY_REVISION_CONFLICT',
          'ok',
        ]);
        expect(writers.map((writer) => writer.calls.length).sort()).toEqual([
          0, 1,
        ]);
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(POLICIES, { category_id: TRAVEL_ID })).toHaveLength(
          1,
        );
        expect(await epoch()).toBe(1);
      });

      it('a content mutation and an assignment touching its category: the content write never lands on a revision it did not read', async () => {
        await seed(baseRows());
        const race = holdBoth();
        holdContentReads(race, 1);
        holdRuns(race, 1);
        const policy = policyWriter({ categoryId: TRAVEL_ID });
        const assignment = assignmentWriter();

        const [contentSettled, assignmentSettled] = await within(
          Promise.allSettled([
            makeService().withPolicyContentMutation(String(TRAVEL_ID), policy),
            makeService().withPolicyCategoryAssignment(
              String(TRAVEL_ID),
              undefined,
              assignment,
            ),
          ]),
          'the content mutation and the assignment',
        );

        expect(race.arrived()).toBe(2);
        expect(outcome(assignmentSettled)).toBe('ok');
        const [travel] = await rowsOf(CATEGORIES, { _id: TRAVEL_ID });
        const policyRows = await rowsOf(POLICIES, { category_id: TRAVEL_ID });
        if (contentSettled.status === 'fulfilled') {
          // The content write committed first, from the revision it read (3
          // to 4): the assignment ran again after it and touched it once more.
          expect(policy.revisionsInRun).toEqual([4]);
          expect(travel.revision).toBe(5);
          expect(policyRows).toHaveLength(1);
          expect(await epoch()).toBe(2);
        } else {
          expect(outcome(contentSettled)).toBe(
            '409 POLICY_CATEGORY_REVISION_CONFLICT',
          );
          expect(policy.calls).toEqual([]);
          expect(travel.revision).toBe(4);
          expect(policyRows).toEqual([]);
          expect(await epoch()).toBe(1);
        }
      });

      it('two assignments to one category both land, neither lost', async () => {
        await seed(baseRows());
        const race = holdBoth();
        holdRuns(race, 2);
        const writers = [
          assignmentWriter({ offerId: OFFER_A }),
          assignmentWriter({ offerId: OFFER_B }),
        ];

        const settled = await within(
          Promise.allSettled(
            writers.map((writer) =>
              makeService().withPolicyCategoryAssignment(
                String(TRAVEL_ID),
                'Food',
                writer,
              ),
            ),
          ),
          'both assignments',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome)).toEqual(['ok', 'ok']);
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 5 }),
        ]);
        expect(await rowsOf(CATEGORIES, { _id: FOOD_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(
          (await rowsOf(OFFERS)).map((row) => row.written === true),
        ).toEqual([true, true]);
        expect(await epoch()).toBe(2);
      });

      it('an assignment and a retire of its category at once: exactly one of them lands', async () => {
        await seed(baseRows());
        const race = holdBoth();
        holdRuns(race, 2);
        const writer = assignmentWriter();

        const [assigned, retired] = await within(
          Promise.allSettled([
            makeService().withPolicyCategoryAssignment(
              String(TRAVEL_ID),
              undefined,
              writer,
            ),
            makeService().retire(String(TRAVEL_ID), retireDto(3)),
          ]),
          'the assignment and the retire',
        );

        expect(race.arrived()).toBe(2);
        const [travel] = await rowsOf(CATEGORIES, { _id: TRAVEL_ID });
        const [offerRow] = await rowsOf(OFFERS, { _id: OFFER_A });
        if (retired.status === 'fulfilled') {
          expect(outcome(assigned)).toBe('409 POLICY_CATEGORY_INACTIVE');
          expect(writer.calls).toEqual([]);
          expect(offerRow.written).toBeUndefined();
          expect(travel).toMatchObject({
            lifecycle_status: 'retired',
            revision: 4,
          });
        } else {
          expect(outcome(retired)).toBe(
            '409 POLICY_CATEGORY_REVISION_CONFLICT',
          );
          expect(outcome(assigned)).toBe('ok');
          expect(offerRow.written).toBe(true);
          expect(travel).toMatchObject({
            lifecycle_status: 'active',
            revision: 4,
          });
        }
      });

      it('a retire committed first: the assignment that follows answers 409 and writes nothing', async () => {
        await seed(baseRows());
        await makeService().retire(String(TRAVEL_ID), retireDto(3));
        const writer = assignmentWriter();

        await expect(
          makeService().withPolicyCategoryAssignment(
            String(TRAVEL_ID),
            undefined,
            writer,
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            code: 'POLICY_CATEGORY_INACTIVE',
          }),
        });

        expect(writer.calls).toEqual([]);
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ lifecycle_status: 'retired', revision: 4 }),
        ]);
      });

      it('two involve assignments of one new name: one category and one alias, both writers given the name', async () => {
        await seed(baseRows());
        const race = holdBoth();
        holdRuns(race, 2);
        const writers = [
          assignmentWriter({ offerId: OFFER_A }),
          assignmentWriter({ offerId: OFFER_B }),
        ];

        const settled = await within(
          Promise.allSettled(
            writers.map((writer) =>
              makeService().withInvolveCategoryAssignment(
                'New Arrivals',
                writer,
              ),
            ),
          ),
          'both involve assignments',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome)).toEqual(['ok', 'ok']);
        for (const writer of writers) {
          expect(writer.calls[writer.calls.length - 1]).toEqual({
            assignment: { categories_normalized: 'new arrivals' },
            inRun: true,
          });
        }
        const created = await rowsOf(CATEGORIES, {
          name_normalized: 'new arrivals',
        });
        expect(created).toEqual([expect.objectContaining({ revision: 2 })]);
        expect(await rowsOf(SOURCES, { source_key: 'new arrivals' })).toEqual([
          expect.objectContaining({
            category_id: created[0]._id,
            source: 'involve',
          }),
        ]);
      });

      it('an involve assignment and a content mutation of one category: the content write never lands on a revision it did not read', async () => {
        await seed(baseRows());
        const race = holdBoth();
        holdContentReads(race, 1);
        holdRuns(race, 1);
        const policy = policyWriter({ categoryId: GADGETS_ID });

        const [contentSettled, involveSettled] = await within(
          Promise.allSettled([
            makeService().withPolicyContentMutation(String(GADGETS_ID), policy),
            makeService().withInvolveCategoryAssignment(
              'Gadgets',
              assignmentWriter(),
            ),
          ]),
          'the content mutation and the involve assignment',
        );

        expect(race.arrived()).toBe(2);
        expect(outcome(involveSettled)).toBe('ok');
        const [gadgets] = await rowsOf(CATEGORIES, { _id: GADGETS_ID });
        if (contentSettled.status === 'fulfilled') {
          expect(policy.revisionsInRun).toEqual([6]);
          expect(gadgets.revision).toBe(7);
          expect(await epoch()).toBe(2);
        } else {
          expect(outcome(contentSettled)).toBe(
            '409 POLICY_CATEGORY_REVISION_CONFLICT',
          );
          expect(policy.calls).toEqual([]);
          expect(gadgets.revision).toBe(6);
          expect(await epoch()).toBe(1);
        }
      });

      it.each([
        [
          'an assignment',
          () =>
            makeService().withPolicyCategoryAssignment(
              String(TRAVEL_ID),
              undefined,
              assignmentWriter({ offerId: OFFER_B }),
            ),
        ],
        [
          'an involve assignment',
          () =>
            makeService().withInvolveCategoryAssignment(
              'Travel Deals',
              assignmentWriter({ offerId: OFFER_B }),
            ),
        ],
      ])(
        '%s committed after the content mutation reads the revision: the content mutation answers 409 and writes nothing',
        async (_name, other) => {
          await seed(baseRows());
          const original = categories.findOne.bind(categories) as (
            ...args: unknown[]
          ) => QueryLike;
          let done = false;
          jest.spyOn(categories, 'findOne').mockImplementation(((
            ...args: unknown[]
          ) => {
            const query = original(...args);
            const [filter = {}] = args as [Row?];
            const isRevisionRead =
              JSON.stringify(Object.keys(filter)) ===
              JSON.stringify(['_id', 'lifecycle_status']);
            if (done || !isRevisionRead) return query;
            done = true;
            const exec = query.exec.bind(query);
            query.exec = async (...rest: unknown[]) => {
              const answer = await exec(...rest);
              await other();
              return answer;
            };
            return query;
          }) as never);
          const policy = policyWriter({ categoryId: TRAVEL_ID });

          await expect(
            makeService().withPolicyContentMutation(String(TRAVEL_ID), policy),
          ).rejects.toMatchObject({
            response: expect.objectContaining({
              code: 'POLICY_CATEGORY_REVISION_CONFLICT',
            }),
          });

          expect(policy.calls).toEqual([]);
          expect(await rowsOf(POLICIES, { category_id: TRAVEL_ID })).toEqual(
            [],
          );
          expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
            expect.objectContaining({ revision: 4 }),
          ]);
          expect(await epoch()).toBe(1);
        },
      );

      it('an assignment and an involve assignment touching one category both land, neither lost', async () => {
        await seed(baseRows());
        const race = holdBoth();
        holdRuns(race, 2);

        const settled = await within(
          Promise.allSettled([
            makeService().withPolicyCategoryAssignment(
              String(GADGETS_ID),
              undefined,
              assignmentWriter({ offerId: OFFER_A }),
            ),
            makeService().withInvolveCategoryAssignment(
              'Gadgets',
              assignmentWriter({ offerId: OFFER_B }),
            ),
          ]),
          'the assignment and the involve assignment',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome)).toEqual(['ok', 'ok']);
        expect(await rowsOf(CATEGORIES, { _id: GADGETS_ID })).toEqual([
          expect.objectContaining({ revision: 7 }),
        ]);
        expect(await epoch()).toBe(2);
      });
    });
  },
);
