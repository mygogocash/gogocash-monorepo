import {
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import { CategoryIntegrityService } from './category-integrity.service';
import { MongoPolicyIntegrityFenceAdapter } from './policy-integrity-fence.mongo.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  PolicyIntegrityFenceService,
} from './policy-integrity-fence.service';
import { MongoPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.mongo.adapter';
import {
  PolicyMediaAssetRegistryService,
  policyMediaUrlHash,
} from './policy-media-asset-registry.service';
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
 * #6462 Part 8, the money rules on a real replica set, for the two
 * transactions this Part moves onto `TransactionPort.run`:
 * `createCategoryWithIntegrity` (reached through `createLegacyCategory`) and
 * `updateLegacyCategoryMetadata`.
 *   - Rollback: each write refused by the store in turn, and a failure after
 *     the last write, leave nothing of the run committed: no category, alias,
 *     registry touch, cleanup journal or integrity epoch.
 *   - No media I/O inside a transaction: the cleanup after a metadata commit,
 *     and its media delete, run with no transaction open.
 *   - Two callers at once give one outcome: both callers are held where they
 *     open their transaction until both are there, then released.
 * These tests were written and run against main's service first; only
 * `makeService` changes with the move.
 */
const T0 = new Date('2026-11-19T05:00:00.000Z');
const CATEGORIES = 'categories';
const SOURCES = 'policy_category_sources';
const REGISTRY = 'policy_media_asset_registry';
const CLEANUPS = 'policy_media_cleanup';

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462800000000000000${String(80000 + serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const TRAVEL_ID = oid(11);
const FOOD_ID = oid(12);
const OLD_ICON = 'https://media.example/categories/money-old-icon.png';
const OLD_BANNER = 'https://media.example/categories/money-old-banner.png';
const NEW_ICON = 'https://media.example/categories/money-new-icon.png';
const NEW_BANNER = 'https://media.example/categories/money-new-banner.png';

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
  image: OLD_ICON,
  banner: OLD_BANNER,
});
const FOOD = category(FOOD_ID, { name: 'Food', name_normalized: 'food' });

/** A valid command-owned object, as a committed media write stores it. */
function ownedAsset(name: string): Row {
  const sha = 'c'.repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `category-update:${TRAVEL_ID.toHexString()}:money:image`,
    owner_attempt_token: 'money-attempt',
    url: `https://media.example/categories/${name}`,
    bucket: 'media',
    object_key: `categories/category-update/money/${sha}.png`,
    sha256: sha,
    original_name: name,
    content_type: 'image/png',
  };
}

/** The registry's active row for `asset`, or for a bare url. */
function registryRow(serial: number, url: string, asset?: Row): Row {
  const sha = 'd'.repeat(64);
  return {
    _id: oid(serial),
    url_hash: policyMediaUrlHash(url),
    url,
    state: 'active',
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: asset?.owner_key ?? `money-owner-${serial}`,
    owner_attempt_token:
      asset?.owner_attempt_token ?? `money-attempt-${serial}`,
    bucket: 'media',
    object_key: asset?.object_key ?? `categories/money/${serial}/${sha}.png`,
    sha256: asset?.sha256 ?? sha,
    original_name: asset?.original_name ?? `money-${serial}.png`,
    ...(asset?.content_type ? { content_type: asset.content_type } : {}),
    createdAt: T0,
    updatedAt: T0,
  };
}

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
  'category integrity transactions on a real replica set (#6462 Part 8)',
  () => {
    jest.setTimeout(120_000);
    const database = `category_integrity_money_${process.pid}_${Date.now()}`;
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

    type MediaCall = { call: string; inTransaction: number };
    const mediaCalls: MediaCall[] = [];
    /** Every session the services open, to see whether one is in a transaction. */
    const sessions: ClientSession[] = [];

    const inTransaction = () =>
      sessions.filter((session) => session.inTransaction()).length;

    const media = {
      deleteCommandOwnedStrict: async () => {
        mediaCalls.push({
          call: 'deleteCommandOwnedStrict',
          inTransaction: inTransaction(),
        });
      },
    };

    type Harness = {
      service: CategoryIntegrityService;
      cleanup: PolicyMediaCleanupService;
    };

    /**
     * The service on its real adapters. #6462 Part 8 changes only this
     * construction.
     */
    function makeService(): Harness {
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
      const cleanup = new PolicyMediaCleanupService(
        media as never,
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
      const service = new CategoryIntegrityService(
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
      return { service, cleanup };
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
      for (const collection of [CATEGORIES, SOURCES, REGISTRY, CLEANUPS]) {
        await sideConnection.db!.command({
          collMod: collection,
          validator: {},
        });
      }
    }

    async function seed(
      rows: {
        latch?: boolean;
        categories?: Row[];
        sources?: Row[];
        registry?: Row[];
        writeCommands?: Row[];
      } = {},
    ): Promise<void> {
      mediaCalls.length = 0;
      sessions.length = 0;
      await clearValidators();
      await Promise.all(
        [
          categories,
          offers,
          sources,
          registries,
          cleanups,
          lifecycles,
          writeCommands,
          states,
        ].map((model) => model.collection.deleteMany({})),
      );
      if (rows.latch !== false) {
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
      for (const row of rows.categories ?? []) {
        await categories.collection.insertOne(row);
      }
      for (const row of rows.sources ?? []) {
        await sources.collection.insertOne(row);
      }
      for (const row of rows.registry ?? []) {
        await registries.collection.insertOne(row);
      }
      for (const row of rows.writeCommands ?? []) {
        await writeCommands.collection.insertOne(row);
      }
    }

    const side = (name: string) => sideConnection.collection(name);
    const epoch = async () =>
      (await side('policy_integrity_states').findOne({ _id: STATE_ID }))
        ?.write_epoch;
    const rowsOf = (name: string, filter: Row = {}) =>
      side(name).find(filter).sort({ _id: 1 }).toArray();

    /** The model method's first query, matched by `picks`, fails after it is sent. */
    function failAfterTheWrite(
      model: Model<any>,
      method: 'findOneAndUpdate',
      picks: (filter: Row) => boolean,
    ): void {
      const original = model[method].bind(model) as (
        ...args: unknown[]
      ) => QueryLike;
      let done = false;
      jest.spyOn(model, method).mockImplementation(((...args: unknown[]) => {
        const query = original(...args);
        const [filter = {}] = args as [Row?];
        if (done || !picks(filter)) return query;
        done = true;
        const exec = query.exec.bind(query);
        query.exec = async (...rest: unknown[]) => {
          await exec(...rest);
          throw new Error('failed after the write, inside the run');
        };
        return query;
      }) as never);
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

    beforeEach(() => {
      const startSession = connection.startSession.bind(connection) as (
        ...args: unknown[]
      ) => Promise<ClientSession>;
      jest.spyOn(connection, 'startSession').mockImplementation((async (
        ...args: unknown[]
      ) => {
        const session = await startSession(...args);
        sessions.push(session);
        return session;
      }) as never);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      await sideConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describe('createCategoryWithIntegrity rolls back as one transaction (site :320)', () => {
      it('the category insert refused by the store writes nothing', async () => {
        await seed({ categories: [FOOD] });
        await setValidator(CATEGORIES, { name: { $ne: 'Refused Name' } });

        await expect(
          makeService().service.createLegacyCategory('Refused Name'),
        ).rejects.toMatchObject({ code: 121 });

        expect(await rowsOf(CATEGORIES)).toHaveLength(1);
        expect(await rowsOf(SOURCES)).toEqual([]);
        expect(await epoch()).toBe(0);
      });

      it('the alias reservation refused after the insert leaves no category, no alias and the epoch unchanged', async () => {
        await seed({ categories: [FOOD] });
        await setValidator(SOURCES, { source_key: { $ne: 'refused alias' } });

        await expect(
          makeService().service.createLegacyCategory('Refused Alias'),
        ).rejects.toMatchObject({ code: 121 });

        expect(
          await rowsOf(CATEGORIES, { name_normalized: 'refused alias' }),
        ).toEqual([]);
        expect(await rowsOf(SOURCES)).toEqual([]);
        expect(await epoch()).toBe(0);
      });

      it('a failure after the alias reservation leaves neither the category nor the alias', async () => {
        await seed({ categories: [FOOD] });
        failAfterTheWrite(
          sources,
          'findOneAndUpdate',
          (filter) => filter.source_key === 'late failure',
        );

        await expect(
          makeService().service.createLegacyCategory('Late Failure'),
        ).rejects.toThrow('failed after the write, inside the run');

        expect(
          await rowsOf(CATEGORIES, { name_normalized: 'late failure' }),
        ).toEqual([]);
        expect(await rowsOf(SOURCES)).toEqual([]);
        expect(await epoch()).toBe(0);
      });

      it('commits the category, its alias and one epoch together', async () => {
        await seed({ categories: [FOOD] });

        const created =
          await makeService().service.createLegacyCategory('Fresh Finds');

        const [row] = await rowsOf(CATEGORIES, {
          name_normalized: 'fresh finds',
        });
        expect(row).toMatchObject({
          name: 'Fresh Finds',
          lifecycle_status: 'active',
          revision: 1,
        });
        expect(String((created as { _id?: unknown })._id)).toBe(
          String(row._id),
        );
        expect(await rowsOf(SOURCES)).toEqual([
          expect.objectContaining({
            category_id: row._id,
            source: 'legacy',
            source_key: 'fresh finds',
          }),
        ]);
        expect(await epoch()).toBe(1);
      });
    });

    describe('updateLegacyCategoryMetadata rolls back as one transaction (site :391)', () => {
      /** The rows before the update, to compare after a rollback. */
      async function before() {
        return {
          categories: await rowsOf(CATEGORIES),
          sources: await rowsOf(SOURCES),
          registry: await rowsOf(REGISTRY),
          cleanups: await rowsOf(CLEANUPS),
          epoch: await epoch(),
        };
      }

      async function expectUnchanged(
        snapshot: Awaited<ReturnType<typeof before>>,
      ): Promise<void> {
        expect(await before()).toEqual(snapshot);
      }

      const seedTracked = () =>
        seed({
          categories: [TRAVEL, FOOD],
          registry: [registryRow(51, NEW_BANNER)],
        });

      it('the registry touch refused by the store writes nothing', async () => {
        await seedTracked();
        const snapshot = await before();
        await setValidator(REGISTRY, { revision: { $lt: 2 } });

        await expect(
          makeService().service.updateLegacyCategoryMetadata(
            String(TRAVEL_ID),
            { name: 'Trips', banner: NEW_BANNER },
          ),
        ).rejects.toMatchObject({ code: 121 });

        await expectUnchanged(snapshot);
      });

      it('the category write refused after the touch leaves the registry row untouched', async () => {
        await seedTracked();
        const snapshot = await before();
        await setValidator(CATEGORIES, { name: { $ne: 'Trips' } });

        await expect(
          makeService().service.updateLegacyCategoryMetadata(
            String(TRAVEL_ID),
            { name: 'Trips', banner: NEW_BANNER },
          ),
        ).rejects.toMatchObject({ code: 121 });

        await expectUnchanged(snapshot);
      });

      it('the journal write refused after the category write leaves the category and the registry row unchanged', async () => {
        await seedTracked();
        const snapshot = await before();
        await setValidator(CLEANUPS, {
          reason: { $ne: 'legacy-category-replaced' },
        });

        await expect(
          makeService().service.updateLegacyCategoryMetadata(
            String(TRAVEL_ID),
            { name: 'Trips', banner: NEW_BANNER },
          ),
        ).rejects.toMatchObject({ code: 121 });

        await expectUnchanged(snapshot);
      });

      it('the rename alias refused after the journal leaves the category, the registry row and the journal unchanged', async () => {
        await seedTracked();
        const snapshot = await before();
        await setValidator(SOURCES, { source_key: { $ne: 'trips' } });

        await expect(
          makeService().service.updateLegacyCategoryMetadata(
            String(TRAVEL_ID),
            { name: 'Trips', banner: NEW_BANNER },
          ),
        ).rejects.toMatchObject({ code: 121 });

        await expectUnchanged(snapshot);
      });

      it('a failure after the last write leaves nothing committed and runs no cleanup', async () => {
        await seedTracked();
        const snapshot = await before();
        const harness = makeService();
        const processRequest = jest.spyOn(harness.cleanup, 'processRequest');
        failAfterTheWrite(
          sources,
          'findOneAndUpdate',
          (filter) => filter.source_key === 'trips',
        );

        await expect(
          harness.service.updateLegacyCategoryMetadata(String(TRAVEL_ID), {
            name: 'Trips',
            banner: NEW_BANNER,
          }),
        ).rejects.toThrow('failed after the write, inside the run');

        await expectUnchanged(snapshot);
        expect(processRequest).not.toHaveBeenCalled();
      });

      it('a compare-and-set that matches nothing after the touch leaves the registry row untouched', async () => {
        await seed({
          categories: [{ ...TRAVEL, revision: '3' }],
          registry: [registryRow(52, NEW_BANNER)],
        });
        const snapshot = await before();

        await expect(
          makeService().service.updateLegacyCategoryMetadata(
            String(TRAVEL_ID),
            { banner: NEW_BANNER },
          ),
        ).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'POLICY_CATEGORY_REVISION_CONFLICT',
          }),
        });

        await expectUnchanged(snapshot);
      });

      it('commits the touch, the category, the journal, the alias and one epoch together', async () => {
        await seedTracked();

        await makeService().service.updateLegacyCategoryMetadata(
          String(TRAVEL_ID),
          { name: 'Trips', banner: NEW_BANNER },
        );

        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({
            name: 'Trips',
            name_normalized: 'trips',
            banner: NEW_BANNER,
            revision: 4,
          }),
        ]);
        expect(await rowsOf(REGISTRY)).toEqual([
          expect.objectContaining({ url: NEW_BANNER, revision: 2 }),
        ]);
        expect(await rowsOf(CLEANUPS)).toEqual([
          expect.objectContaining({
            request_key: `legacy-category-media:${TRAVEL_ID.toHexString()}:v1`,
            reason: 'legacy-category-replaced',
          }),
        ]);
        expect(await rowsOf(SOURCES)).toEqual([
          expect.objectContaining({
            category_id: TRAVEL_ID,
            source: 'legacy',
            source_key: 'trips',
          }),
        ]);
        // The metadata run, then the cleanup's own quarantine run.
        expect(await epoch()).toBe(2);
      });
    });

    describe('no media I/O inside a transaction (#6462 Part 8)', () => {
      it('the cleanup after a metadata commit, and its media delete, run with no transaction open', async () => {
        const owned = ownedAsset('money-owned-icon.png');
        await seed({
          categories: [
            { ...TRAVEL, image: owned.url as string, image_asset: owned },
          ],
          registry: [registryRow(53, owned.url as string, owned)],
          writeCommands: [
            {
              _id: oid(61),
              request_key: 'money-owner-command',
              payload_hash: 'e'.repeat(64),
              owner_type: 'category',
              owner_id: TRAVEL_ID,
              operation: 'category-update',
              status: 'committed',
              attempt_token: 'money-attempt',
              attempts: 1,
              planned_assets: [
                { role: 'image', upload_state: 'confirmed', asset: owned },
              ],
              createdAt: T0,
              updatedAt: T0,
            },
          ],
        });
        const harness = makeService();
        const atCleanup: number[] = [];
        const processRequest = harness.cleanup.processRequest.bind(
          harness.cleanup,
        );
        jest
          .spyOn(harness.cleanup, 'processRequest')
          .mockImplementation(async (key: string) => {
            atCleanup.push(inTransaction());
            return processRequest(key);
          });

        const result = await harness.service.updateLegacyCategoryMetadata(
          String(TRAVEL_ID),
          { image: NEW_ICON },
        );

        expect(atCleanup).toEqual([0]);
        expect(mediaCalls).toEqual([
          { call: 'deleteCommandOwnedStrict', inTransaction: 0 },
        ]);
        expect(result).not.toHaveProperty('media_cleanup_pending');
        expect(await rowsOf(REGISTRY)).toEqual([
          expect.objectContaining({ url: owned.url, state: 'deleted' }),
        ]);
      });

      it('a create opens one transaction and calls no cleanup', async () => {
        await seed({ categories: [FOOD] });
        const harness = makeService();
        const processRequest = jest.spyOn(harness.cleanup, 'processRequest');

        await harness.service.createLegacyCategory('Fresh Finds');

        expect(processRequest).not.toHaveBeenCalled();
        expect(mediaCalls).toEqual([]);
        expect(sessions).toHaveLength(1);
      });
    });

    describe('two callers at once give one outcome (#6462 Part 8)', () => {
      /**
       * Each caller waits where it opens its transaction (or, for `latch`,
       * after its activation-latch read), until both are there. With
       * `first`, that caller is released alone and the other only after it
       * settles.
       */
      function holdBoth(where: 'run' | 'latch' = 'run') {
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
        if (where === 'run') {
          const startSession = (
            connection.startSession as jest.Mock
          ).getMockImplementation() as (...args: unknown[]) => Promise<unknown>;
          let held = 0;
          jest.spyOn(connection, 'startSession').mockImplementation((async (
            ...args: unknown[]
          ) => {
            if (held < 2) {
              held += 1;
              await arrive();
            }
            return startSession(...args);
          }) as never);
        } else {
          const original = states.findOne.bind(states) as (
            ...args: unknown[]
          ) => QueryLike;
          let held = 0;
          jest.spyOn(states, 'findOne').mockImplementation(((
            ...args: unknown[]
          ) => {
            const query = original(...args);
            const [filter = {}] = args as [Row?];
            const isLatch =
              Object.keys(filter).length === 1 &&
              filter.key === 'category-integrity';
            if (!isLatch || held >= 2) return query;
            held += 1;
            const exec = query.exec.bind(query);
            query.exec = async (...rest: unknown[]) => {
              const answer = await exec(...rest);
              await arrive();
              return answer;
            };
            return query;
          }) as never);
        }
        return { arrived: () => arrived };
      }

      function outcome(settled: PromiseSettledResult<unknown>) {
        if (settled.status === 'fulfilled') return 'ok';
        const error = settled.reason;
        if (error instanceof HttpException) {
          return `${error.getStatus()} ${String(
            (error.getResponse() as { message?: unknown }).message ??
              error.message,
          )}`;
        }
        return `${(error as Error)?.name}: ${(error as Error)?.message}`;
      }

      it('two enforced creates of one name: one creates it, the other answers 409', async () => {
        await seed({ categories: [FOOD] });
        const race = holdBoth('run');

        const settled = await within(
          Promise.allSettled([
            makeService().service.createLegacyCategory('Race Name'),
            makeService().service.createLegacyCategory('race   name'),
          ]),
          'both creates',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome).sort()).toEqual([
          expect.stringMatching(
            /^409 A category named "(Race Name|race name)" already exists or is reserved\.$/,
          ),
          'ok',
        ]);
        expect(
          await rowsOf(CATEGORIES, { name_normalized: 'race name' }),
        ).toHaveLength(1);
        expect(await rowsOf(SOURCES, { source_key: 'race name' })).toHaveLength(
          1,
        );
        expect(await epoch()).toBe(1);
      });

      it('two legacy creates of one name before activation: one creates it, the other answers 400', async () => {
        await seed({ latch: false });
        const race = holdBoth('latch');

        const settled = await within(
          Promise.allSettled([
            makeService().service.createLegacyCategory('Race Name'),
            makeService().service.createLegacyCategory('Race Name'),
          ]),
          'both creates',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome).sort()).toEqual([
          '400 A category named "Race Name" already exists.',
          'ok',
        ]);
        expect(await rowsOf(CATEGORIES, { name: 'Race Name' })).toHaveLength(1);
      });

      it('two categories renamed to one name: one takes it, the other answers 409', async () => {
        await seed({ categories: [TRAVEL, FOOD] });
        const race = holdBoth('run');

        const settled = await within(
          Promise.allSettled([
            makeService().service.updateLegacyCategoryMetadata(
              String(TRAVEL_ID),
              { name: 'Trips' },
            ),
            makeService().service.updateLegacyCategoryMetadata(
              String(FOOD_ID),
              { name: 'Trips' },
            ),
          ]),
          'both renames',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome).sort()).toEqual([
          '409 A category named "Trips" already exists or is reserved.',
          'ok',
        ]);
        const named = await rowsOf(CATEGORIES, { name_normalized: 'trips' });
        expect(named).toHaveLength(1);
        expect(await rowsOf(SOURCES, { source_key: 'trips' })).toEqual([
          expect.objectContaining({ category_id: named[0]._id }),
        ]);
      });

      it('two updates of one category both land, neither lost', async () => {
        await seed({ categories: [TRAVEL] });
        const race = holdBoth('run');

        const settled = await within(
          Promise.allSettled([
            makeService().service.updateLegacyCategoryMetadata(
              String(TRAVEL_ID),
              { image: NEW_ICON },
            ),
            makeService().service.updateLegacyCategoryMetadata(
              String(TRAVEL_ID),
              { banner: NEW_BANNER },
            ),
          ]),
          'both updates',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome)).toEqual(['ok', 'ok']);
        const [row] = await rowsOf(CATEGORIES, { _id: TRAVEL_ID });
        expect(row).toMatchObject({
          image: NEW_ICON,
          banner: NEW_BANNER,
          revision: 5,
        });
        expect(
          (await rowsOf(CLEANUPS)).map((cleanup) => cleanup.asset?.url).sort(),
        ).toEqual([OLD_BANNER, OLD_ICON]);
      });

      const retireDto = {
        request_key: 'money-race-retire',
        expected_revision: 3,
      };

      it('an update and a retire of one category at once: exactly one of them changes it', async () => {
        await seed({ categories: [TRAVEL] });
        const race = holdBoth('run');

        const [retired, updated] = await within(
          Promise.allSettled([
            makeService().service.retire(String(TRAVEL_ID), retireDto),
            makeService().service.updateLegacyCategoryMetadata(
              String(TRAVEL_ID),
              { name: 'Trips' },
            ),
          ]),
          'the retire and the update',
        );

        expect(race.arrived()).toBe(2);
        const [row] = await rowsOf(CATEGORIES, { _id: TRAVEL_ID });
        if (retired.status === 'fulfilled') {
          expect(outcome(updated)).toBe('404 Category not found or inactive');
          expect(row).toMatchObject({
            name: 'Travel Deals',
            lifecycle_status: 'retired',
            revision: 4,
          });
        } else {
          expect(outcome(retired)).toBe(
            '409 Category changed; refresh and try again.',
          );
          expect(outcome(updated)).toBe('ok');
          expect(row).toMatchObject({
            name: 'Trips',
            lifecycle_status: 'active',
            revision: 4,
          });
        }
      });

      it('a retire committed first: the update that follows answers 404 and changes nothing', async () => {
        await seed({ categories: [TRAVEL] });
        await makeService().service.retire(String(TRAVEL_ID), retireDto);

        await expect(
          makeService().service.updateLegacyCategoryMetadata(
            String(TRAVEL_ID),
            { name: 'Trips' },
          ),
        ).rejects.toBeInstanceOf(NotFoundException);

        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({
            name: 'Travel Deals',
            lifecycle_status: 'retired',
            revision: 4,
          }),
        ]);
        expect(await rowsOf(SOURCES, { source_key: 'trips' })).toEqual([]);
      });

      it('an update committed first: the retire that follows answers 409', async () => {
        await seed({ categories: [TRAVEL] });
        await makeService().service.updateLegacyCategoryMetadata(
          String(TRAVEL_ID),
          { name: 'Trips' },
        );

        await expect(
          makeService().service.retire(String(TRAVEL_ID), retireDto),
        ).rejects.toBeInstanceOf(ConflictException);

        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({
            name: 'Trips',
            lifecycle_status: 'active',
            revision: 4,
          }),
        ]);
      });
    });
  },
);
