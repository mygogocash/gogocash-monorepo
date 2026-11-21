import { createHash } from 'node:crypto';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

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
 * #6462 Part 10, the money rules on a real replica set, for the lifecycle
 * transaction this Part moves onto `TransactionPort.run` (`executeLifecycle`,
 * behind `deleteContent`, `retire` and `purge`):
 *   - Rollback: each write refused by the store in turn leaves nothing of the
 *     run committed: no command, banner clear, policy delete, cleanup
 *     journal, retire, purge, alias tombstone or integrity epoch.
 *   - A duplicate request key ends the run after one attempt: the store's
 *     duplicate on the command insert answers the committed winner, or 409
 *     when the winner has no answer, and nothing of the loser commits; any
 *     other refusal reaches the caller as the store threw it.
 *   - Two callers at once give one outcome: the same key twice, two keys on
 *     one revision, a retire against a content delete, and two purges, held
 *     where they open their transaction until both are there, then released.
 * These tests were written and run against main's service first.
 */
const T0 = new Date('2026-11-21T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1_000;
const CATEGORIES = 'categories';
const SOURCES = 'policy_category_sources';
const POLICIES = 'policies';
const CLEANUPS = 'policy_media_cleanup';
const LIFECYCLES = 'policy_lifecycle_commands';

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462100000000000000${String(80000 + serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const TRAVEL_ID = oid(11);
const FOOD_ID = oid(12);
const RETIRED_ID = oid(13);

type Row = Record<string, unknown>;

function payloadHashOf(
  operation: 'delete-content' | 'retire' | 'purge',
  categoryId: Types.ObjectId,
  expectedRevision: number,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        operation,
        category_id: String(categoryId),
        expected_revision: expectedRevision,
      }),
    )
    .digest('hex');
}

function ownedAsset(slot: 'icon' | 'banner'): Row {
  const sha = (slot === 'icon' ? 'e' : 'f').repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `category-aggregate:money:${slot}`,
    owner_attempt_token: 'money-attempt',
    url: `https://media.example/categories/money-${slot}.png`,
    bucket: 'media',
    object_key: `categories/money/${slot}/${sha}.png`,
    sha256: sha,
    original_name: `money-${slot}.png`,
  };
}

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
  };
}

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
  icon_key: 'travel',
  banner: 'https://media.example/categories/money-banner.png',
  banner_asset: ownedAsset('banner'),
});
const FOOD = category(FOOD_ID, {
  name: 'Food',
  name_normalized: 'food',
  revision: 2,
});
const RETIRED = category(RETIRED_ID, {
  name: 'Retired',
  name_normalized: 'retired',
  lifecycle_status: 'retired',
  revision: 4,
  retired_at: new Date(T0.getTime() - 31 * DAY_MS),
  purge_after: new Date(T0.getTime() - DAY_MS),
  image_asset: ownedAsset('icon'),
  banner_asset: ownedAsset('banner'),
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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'category integrity lifecycle transaction on a real replica set (#6462 Part 10)',
  () => {
    jest.setTimeout(120_000);
    const database = `category_lifecycle_money_${process.pid}_${Date.now()}`;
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
        policies,
        lifecycles,
      );
      return new CategoryIntegrityService(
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
      for (const collection of [
        CATEGORIES,
        SOURCES,
        POLICIES,
        CLEANUPS,
        LIFECYCLES,
      ]) {
        await sideConnection.db!.command({
          collMod: collection,
          validator: {},
        });
      }
    }

    async function seed(
      rows: { offers?: Row[]; commands?: Row[] } = {},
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
      await categories.collection.insertMany([TRAVEL, FOOD, RETIRED]);
      await sources.collection.insertMany([
        alias(31, TRAVEL_ID, 'legacy', 'travel deals'),
        alias(32, TRAVEL_ID, 'involve', 'trips'),
        alias(33, FOOD_ID, 'legacy', 'food'),
        alias(34, RETIRED_ID, 'legacy', 'retired'),
      ]);
      await policies.collection.insertMany([
        { _id: oid(41), category_id: TRAVEL_ID, locale: 'th' },
        { _id: oid(42), category_id: RETIRED_ID, locale: 'th' },
      ]);
      for (const row of rows.offers ?? []) {
        await offers.collection.insertOne(row);
      }
      for (const row of rows.commands ?? []) {
        await lifecycles.collection.insertOne(row);
      }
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
        policies: await rowsOf(POLICIES),
        cleanups: await rowsOf(CLEANUPS),
        commands: await rowsOf(LIFECYCLES),
        epoch: await epoch(),
      };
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

    /**
     * Runs `side` once, after the first query a model method builds has
     * answered and before the service sends its next command.
     */
    function afterFirstAnswer(
      model: Model<any>,
      method: 'findOne',
      side: () => Promise<void>,
    ): void {
      const original = model[method].bind(model) as (...args: unknown[]) => {
        exec: (...rest: unknown[]) => Promise<unknown>;
      };
      let calls = 0;
      jest.spyOn(model, method).mockImplementation(((...args: unknown[]) => {
        const query = original(...args);
        calls += 1;
        if (calls === 1) {
          const exec = query.exec.bind(query);
          query.exec = async (...rest: unknown[]) => {
            const answer = await exec(...rest);
            await side();
            return answer;
          };
        }
        return query;
      }) as never);
    }

    /** Counts the epoch writes, one for each attempt of a lifecycle run. */
    function countAttempts(): () => number {
      const spy = jest.spyOn(states, 'findOneAndUpdate');
      return () => spy.mock.calls.length;
    }

    /**
     * The command insert meets the store's own duplicate: `winner` lands
     * first through the second client, then a second insert of its key is
     * refused there with E11000, and the insert answers that refusal.
     */
    function duplicateOnCommandInsert(winner: Row): void {
      jest.spyOn(lifecycles, 'create').mockImplementationOnce((async () => {
        await side(LIFECYCLES).insertOne(winner);
        await side(LIFECYCLES).insertOne({
          request_key: winner.request_key,
          payload_hash: 'the second insert of the key',
          category_id: winner.category_id,
          status: 'processing',
          attempt_token: 'the second insert',
          attempts: 1,
        });
        throw new Error('the second insert of the key was not refused');
      }) as never);
    }

    const contentDto = { request_key: 'money-content', expected_revision: 3 };
    const retireDto = { request_key: 'money-retire', expected_revision: 3 };
    const purgeDto = { request_key: 'money-purge', expected_revision: 4 };

    describe('deleteContent rolls back as one transaction (executeLifecycle)', () => {
      const run = () =>
        makeService().deleteContent(String(TRAVEL_ID), contentDto);

      it('the command insert refused writes nothing, the epoch included', async () => {
        await seed();
        await setValidator(LIFECYCLES, { status: { $ne: 'processing' } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('the banner clear refused after the command insert leaves no command and the epoch unchanged', async () => {
        await seed();
        await setValidator(CATEGORIES, { revision: { $ne: 4 } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('the cleanup journal refused after the banner clear and the policy delete leaves the banner, the policy and the command', async () => {
        await seed();
        await setValidator(CLEANUPS, { reason: { $ne: 'content-delete' } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('the command commit refused after every write leaves nothing committed', async () => {
        await seed();
        await setValidator(LIFECYCLES, { status: { $ne: 'committed' } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('a committed delete clears the banner, deletes the policy, journals the banner and commits the command together, bumping the epoch once', async () => {
        await seed();

        const answer = await run();

        expect(answer).toMatchObject({
          request_key: 'money-content',
          operation: 'delete-content',
          category: { _id: String(TRAVEL_ID), revision: 4 },
          policy_deleted: true,
          cleanup_scheduled: 1,
        });
        const [travel] = await rowsOf(CATEGORIES, { _id: TRAVEL_ID });
        expect(travel).not.toHaveProperty('banner');
        expect(travel).not.toHaveProperty('banner_asset');
        expect(travel).toMatchObject({ revision: 4, icon_key: 'travel' });
        expect(await rowsOf(POLICIES, { category_id: TRAVEL_ID })).toEqual([]);
        expect(await rowsOf(CLEANUPS)).toEqual([
          expect.objectContaining({
            request_key: 'money-content',
            reason: 'content-delete',
            owner_id: TRAVEL_ID,
          }),
        ]);
        expect(await rowsOf(LIFECYCLES)).toEqual([
          expect.objectContaining({
            request_key: 'money-content',
            status: 'committed',
            response: answer,
          }),
        ]);
        expect(await epoch()).toBe(1);
      });
    });

    describe('retire rolls back as one transaction (executeLifecycle)', () => {
      const run = () => makeService().retire(String(TRAVEL_ID), retireDto);

      it('the retire refused after the command insert writes nothing', async () => {
        await seed();
        await setValidator(CATEGORIES, {
          lifecycle_status: { $ne: 'retired' },
        });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('the alias tombstones refused after the retire leave the category active', async () => {
        await seed();
        await setValidator(SOURCES, { tombstoned: { $ne: true } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('the command commit refused leaves the category active and its aliases as they were', async () => {
        await seed();
        await setValidator(LIFECYCLES, { status: { $ne: 'committed' } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('a reference refusal after the command insert leaves no command and the epoch unchanged', async () => {
        await seed({
          offers: [
            {
              _id: oid(81),
              source: 'money',
              offer_id: 'money-offer-81',
              categories_normalized: ['trips'],
            },
          ],
        });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({
          status: 409,
          response: expect.objectContaining({
            code: 'POLICY_CATEGORY_REFERENCED',
          }),
        });

        expect(await snapshot()).toEqual(before);
      });

      it('a committed retire retires the category and tombstones its aliases together, bumping the epoch once', async () => {
        await seed();

        const answer = await run();

        expect(answer).toMatchObject({
          request_key: 'money-retire',
          operation: 'retire',
          category: {
            _id: String(TRAVEL_ID),
            lifecycle_status: 'retired',
            revision: 4,
          },
        });
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ lifecycle_status: 'retired', revision: 4 }),
        ]);
        expect(await rowsOf(SOURCES, { category_id: TRAVEL_ID })).toEqual([
          expect.objectContaining({
            active: false,
            tombstoned: true,
            revision: 2,
          }),
          expect.objectContaining({
            active: false,
            tombstoned: true,
            revision: 2,
          }),
        ]);
        expect(await rowsOf(LIFECYCLES)).toEqual([
          expect.objectContaining({
            request_key: 'money-retire',
            status: 'committed',
          }),
        ]);
        expect(await epoch()).toBe(1);
      });
    });

    describe('purge rolls back as one transaction (executeLifecycle)', () => {
      const run = () => makeService().purge(String(RETIRED_ID), purgeDto);

      it('the cleanup journal refused after the command insert writes nothing', async () => {
        await seed();
        await setValidator(CLEANUPS, { reason: { $ne: 'category-purge' } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('the alias tombstones refused after the deletes leave the category, its policy, the journal and the command', async () => {
        await seed();
        await setValidator(SOURCES, { purged_at: { $exists: false } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('the command commit refused after every write leaves nothing committed', async () => {
        await seed();
        await setValidator(LIFECYCLES, { status: { $ne: 'committed' } });
        const before = await snapshot();

        await expect(run()).rejects.toMatchObject({ code: 121 });

        expect(await snapshot()).toEqual(before);
      });

      it('a committed purge deletes the category and its policy, journals both objects and tombstones its aliases together', async () => {
        await seed();

        const answer = await run();

        expect(answer).toEqual({
          request_key: 'money-purge',
          operation: 'purge',
          category_id: String(RETIRED_ID),
          purged: true,
          cleanup_scheduled: 2,
          reference_counts: {
            offer_policy_category_id: 0,
            offer_categories_normalized: 0,
            unique_offers: 0,
          },
        });
        expect(await rowsOf(CATEGORIES, { _id: RETIRED_ID })).toEqual([]);
        expect(await rowsOf(POLICIES, { category_id: RETIRED_ID })).toEqual([]);
        expect(await rowsOf(CLEANUPS)).toHaveLength(2);
        expect(await rowsOf(SOURCES, { category_id: RETIRED_ID })).toEqual([
          expect.objectContaining({
            active: false,
            tombstoned: true,
            revision: 2,
            purged_at: expect.any(Date),
          }),
        ]);
        expect(await epoch()).toBe(1);
      });
    });

    describe('a duplicate request key ends the run after one attempt', () => {
      const winner = (fields: Row): Row => ({
        _id: oid(51),
        request_key: 'money-content',
        payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
        category_id: TRAVEL_ID,
        operation: 'delete-content',
        attempt_token: 'the winner',
        attempts: 1,
        ...fields,
      });

      it("the store's duplicate on the command insert answers the committed winner, and nothing of the loser commits", async () => {
        await seed();
        const response = {
          request_key: 'money-content',
          operation: 'delete-content',
          answered: 'by the winner',
        };
        const won = winner({ status: 'committed', response });
        duplicateOnCommandInsert(won);
        const attempts = countAttempts();
        const before = await snapshot();

        await expect(
          makeService().deleteContent(String(TRAVEL_ID), contentDto),
        ).resolves.toEqual(response);

        expect(attempts()).toBe(1);
        expect(await snapshot()).toEqual({ ...before, commands: [won] });
      });

      it('the winner with no answer yet answers 409, and nothing of the loser commits', async () => {
        await seed();
        const won = winner({ status: 'processing' });
        duplicateOnCommandInsert(won);
        const attempts = countAttempts();
        const before = await snapshot();

        await expect(
          makeService().deleteContent(String(TRAVEL_ID), contentDto),
        ).rejects.toMatchObject({
          status: 409,
          message: 'request_key collided with another policy command',
        });

        expect(attempts()).toBe(1);
        expect(await snapshot()).toEqual({ ...before, commands: [won] });
      });

      it('a winner holding the key for another command answers 409 for the key', async () => {
        await seed();
        const won = winner({
          status: 'committed',
          payload_hash: payloadHashOf('delete-content', FOOD_ID, 2),
          response: { answered: 'for another command' },
        });
        duplicateOnCommandInsert(won);

        await expect(
          makeService().deleteContent(String(TRAVEL_ID), contentDto),
        ).rejects.toMatchObject({
          status: 409,
          message:
            'request_key was already used for a different policy command',
        });
      });

      it('a refusal that is no duplicate reaches the caller as the store threw it, with no replay read', async () => {
        await seed();
        await setValidator(LIFECYCLES, { status: { $ne: 'processing' } });
        const reads = jest.spyOn(lifecycles, 'findOne');
        const before = await snapshot();

        const error = await makeService()
          .deleteContent(String(TRAVEL_ID), contentDto)
          .then(
            () => undefined,
            (reason: unknown) => reason,
          );

        expect(error).toMatchObject({ code: 121 });
        expect((error as Error).name).toBe('MongoServerError');
        expect(error).not.toBeInstanceOf(HttpException);
        // The read before the run and the one inside it; no collision replay.
        expect(reads).toHaveBeenCalledTimes(2);
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('a rival command stored between the read before the run and the run', () => {
      it.each([
        [
          'another payload',
          {
            payload_hash: payloadHashOf('delete-content', FOOD_ID, 2),
            category_id: FOOD_ID,
          },
        ],
        ['the same payload under another operation', { operation: 'retire' }],
      ])(
        'one with the key and %s answers 409 inside the run, and nothing of this run commits',
        async (_name, fields: Row) => {
          await seed();
          const rival: Row = {
            _id: oid(52),
            request_key: 'money-content',
            payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
            category_id: TRAVEL_ID,
            operation: 'delete-content',
            status: 'committed',
            attempt_token: 'the rival',
            attempts: 1,
            response: { answered: 'by the rival' },
            ...fields,
          };
          // The first command read is the one before the run; the rival
          // lands as it answers, so only the read inside the run sees it.
          afterFirstAnswer(lifecycles, 'findOne', async () => {
            await side(LIFECYCLES).insertOne({ ...rival });
          });
          const before = await snapshot();

          await expect(
            makeService().deleteContent(String(TRAVEL_ID), contentDto),
          ).rejects.toMatchObject({
            status: 409,
            message:
              'request_key was already used for a different policy command',
          });

          expect(await snapshot()).toEqual({ ...before, commands: [rival] });
        },
      );
    });

    describe('two callers at once give one outcome', () => {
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

      /** The first two transactions opened wait at the barrier before opening. */
      function holdRuns(barrier: ReturnType<typeof holdBoth>): void {
        const startSession = connection.startSession.bind(connection) as (
          ...args: unknown[]
        ) => Promise<unknown>;
        let held = 0;
        jest.spyOn(connection, 'startSession').mockImplementation((async (
          ...args: unknown[]
        ) => {
          if (held < 2) {
            held += 1;
            await barrier.arrive();
          }
          return startSession(...args);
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

      it('the same request key twice at once: one deletes the content, the other answers its response', async () => {
        await seed();
        const race = holdBoth();
        holdRuns(race);

        const settled = await within(
          Promise.allSettled([
            makeService().deleteContent(String(TRAVEL_ID), contentDto),
            makeService().deleteContent(String(TRAVEL_ID), contentDto),
          ]),
          'both content deletes',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome)).toEqual(['ok', 'ok']);
        const [first, second] = settled as PromiseFulfilledResult<unknown>[];
        expect(first.value).toEqual(second.value);
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(LIFECYCLES)).toEqual([
          expect.objectContaining({ status: 'committed' }),
        ]);
        expect(await rowsOf(CLEANUPS)).toHaveLength(1);
      });

      it('two keys on one revision at once: one deletes the content, the other answers 409', async () => {
        await seed();
        const race = holdBoth();
        holdRuns(race);

        const settled = await within(
          Promise.allSettled([
            makeService().deleteContent(String(TRAVEL_ID), {
              request_key: 'money-content-a',
              expected_revision: 3,
            }),
            makeService().deleteContent(String(TRAVEL_ID), {
              request_key: 'money-content-b',
              expected_revision: 3,
            }),
          ]),
          'both content deletes',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome).sort()).toEqual([
          '409 POLICY_CATEGORY_REVISION_CONFLICT',
          'ok',
        ]);
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(LIFECYCLES)).toEqual([
          expect.objectContaining({ status: 'committed' }),
        ]);
        expect(await rowsOf(CLEANUPS)).toHaveLength(1);
      });

      it('a retire and a content delete of one category at once: one commits, the other answers 409', async () => {
        await seed();
        const race = holdBoth();
        holdRuns(race);

        const settled = await within(
          Promise.allSettled([
            makeService().retire(String(TRAVEL_ID), retireDto),
            makeService().deleteContent(String(TRAVEL_ID), contentDto),
          ]),
          'the retire and the content delete',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome).sort()).toEqual([
          '409 POLICY_CATEGORY_REVISION_CONFLICT',
          'ok',
        ]);
        expect(await rowsOf(CATEGORIES, { _id: TRAVEL_ID })).toEqual([
          expect.objectContaining({ revision: 4 }),
        ]);
        expect(await rowsOf(LIFECYCLES)).toEqual([
          expect.objectContaining({ status: 'committed' }),
        ]);
      });

      it('two purges of one category with two keys at once: one purges, the other answers 404', async () => {
        await seed();
        const race = holdBoth();
        holdRuns(race);

        const settled = await within(
          Promise.allSettled([
            makeService().purge(String(RETIRED_ID), purgeDto),
            makeService().purge(String(RETIRED_ID), {
              request_key: 'money-purge-b',
              expected_revision: 4,
            }),
          ]),
          'both purges',
        );

        expect(race.arrived()).toBe(2);
        expect(settled.map(outcome).sort()).toEqual([
          '404 Category not found',
          'ok',
        ]);
        expect(await rowsOf(CATEGORIES, { _id: RETIRED_ID })).toEqual([]);
        expect(await rowsOf(LIFECYCLES)).toEqual([
          expect.objectContaining({ status: 'committed' }),
        ]);
        expect(await rowsOf(CLEANUPS)).toHaveLength(2);
      });
    });
  },
);
