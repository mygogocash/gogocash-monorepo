import { ConflictException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import {
  BrandGrouping,
  BrandGroupingSchema,
} from 'src/admin/brand-grouping/brand-grouping.schema';
import { MongoBrandGroupingAdapter } from 'src/admin/brand-grouping/brand-grouping.mongo.adapter';
import { BrandGroupingService } from 'src/admin/brand-grouping/brand-grouping.service';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  BrandRoute,
  BrandRouteSchema,
} from 'src/brand/schemas/brand-route.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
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

import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import { CategoryIntegrityService } from './category-integrity.service';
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
    let brands: Model<Brand>;
    let groupings: Model<BrandGrouping>;
    let routes: Model<BrandRoute>;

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
      brands = connection.model(Brand.name, BrandSchema);
      groupings = connection.model(BrandGrouping.name, BrandGroupingSchema);
      routes = connection.model(BrandRoute.name, BrandRouteSchema);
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
          brands,
          groupings,
          routes,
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

      it('a raw duplicate inside withIntegrityMutation rejects with code 11000 and leaves write_epoch at 0', async () => {
        const rows = connection.collection('fence_duplicate_bridge');
        await rows.deleteMany({});
        await rows.createIndex({ slug: 1 }, { unique: true });
        await rows.insertOne({ slug: 'taken' });

        let caught: unknown;
        try {
          await service().withIntegrityMutation(async (session) => {
            await rows.insertOne({ slug: 'taken' }, { session });
          });
        } catch (error) {
          caught = error;
        }

        expect(caught).toMatchObject({ code: 11000 });
        expect(caught).not.toBeInstanceOf(DuplicateKeyError);
        expect(await epoch()).toBe(0);
        expect(await rows.countDocuments({ slug: 'taken' })).toBe(1);
      });

      it('a raw duplicate inside withIntegrityMutationWithTx rejects with DuplicateKeyError and leaves write_epoch at 0', async () => {
        const rows = connection.collection('fence_duplicate_token');
        await rows.deleteMany({});
        await rows.createIndex({ slug: 1 }, { unique: true });
        await rows.insertOne({ slug: 'taken' });

        let caught: unknown;
        try {
          await service().withIntegrityMutationWithTx(async (tx) => {
            await rows.insertOne(
              { slug: 'taken' },
              { session: mongoSessionOf(tx) },
            );
          });
        } catch (error) {
          caught = error;
        }

        expect(caught).toBeInstanceOf(DuplicateKeyError);
        expect((caught as { code?: unknown }).code).toBeUndefined();
        expect(await epoch()).toBe(0);
        expect(await rows.countDocuments({ slug: 'taken' })).toBe(1);
      });

      it('a writer that inserts a row with the session and then throws leaves the row and the epoch absent', async () => {
        const rows = connection.collection('fence_writer_rows');
        await rows.deleteMany({});

        await expect(
          service().withIntegrityMutation(async (session) => {
            await rows.insertOne({ n: 1 }, { session });
            throw new Error('writer stopped');
          }),
        ).rejects.toThrow('writer stopped');

        expect(await rows.countDocuments()).toBe(0);
        expect(await epoch()).toBe(0);
      });

      it("brand grouping Apply with a taken slug answers 409 with today's words", async () => {
        const fence = service();
        const integrityStore = new MongoCategoryIntegrityAdapter(
          categories,
          offers,
          sources as never,
          states as never,
        );
        const integrity = new CategoryIntegrityService(
          connection,
          categories,
          policies as never,
          sources as never,
          commands as never,
          {} as never,
          {} as never,
          fence,
          integrityStore,
          integrityStore,
          new MongoTransactionAdapter(connection),
        );
        const grouping = new BrandGroupingService(
          new MongoBrandGroupingAdapter(offers, brands, groupings, routes),
          integrity,
          { touchAttachInSession: async () => ({ tracked: false }) } as never,
          { appendRequired: async () => undefined } as never,
        );
        await brands.deleteMany({});
        await offers.deleteMany({});
        const first = new Types.ObjectId();
        const second = new Types.ObjectId();
        await offers.collection.insertMany([
          {
            _id: first,
            offer_id: 91001,
            merchant_id: 1,
            offer_name: 'Shopee TH - CPS',
            source: 'involve',
            countries_iso: ['TH'],
            commission_store: 1.4,
          },
          {
            _id: second,
            offer_id: 91002,
            merchant_id: 1,
            offer_name: 'Shopee TH (KOL) - CPS',
            source: 'involve',
            countries_iso: ['TH'],
            commission_store: 0.42,
          },
        ]);
        const originalFindOne = brands.findOne.bind(brands);
        brands.findOne = ((...args: unknown[]) => {
          const query = originalFindOne(
            ...(args as Parameters<Model<Brand>['findOne']>),
          );
          const filter = args[0];
          if (
            filter &&
            typeof filter === 'object' &&
            'brand_slug' in (filter as Record<string, unknown>)
          ) {
            const lean = query.lean.bind(query);
            query.lean = ((...leanArgs: unknown[]) =>
              Promise.resolve(lean(...(leanArgs as []))).then(async (row) => {
                await brands.collection.insertOne({
                  brand_name: 'Shopee',
                  brand_slug: 'shopee',
                  default_country: 'TH',
                  is_global: false,
                  description: '',
                  categories: [],
                });
                return row;
              })) as typeof query.lean;
          }
          return query;
        }) as typeof brands.findOne;

        try {
          await grouping.apply(
            {
              country: 'th',
              offer_ids: [String(first), String(second)],
              brand_name: 'Shopee',
              request_id: 'req-taken-slug',
            },
            HQ_ACCESS,
            { id: 'admin-1', label: 'ops@gogocash.co' },
          );
          throw new Error('Apply resolved');
        } catch (error) {
          expect(error).toBeInstanceOf(ConflictException);
          const conflict = error as ConflictException;
          expect(conflict.getStatus()).toBe(409);
          expect(conflict.message).toBe(
            'A brand called "Shopee" was just created. Preview again.',
          );
        } finally {
          brands.findOne = originalFindOne;
        }

        expect(await epoch()).toBe(0);
        expect(await brands.countDocuments({ brand_slug: 'shopee' })).toBe(1);
      });
    });
  },
);
