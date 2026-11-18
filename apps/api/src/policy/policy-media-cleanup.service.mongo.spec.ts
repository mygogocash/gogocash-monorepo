import { createHash } from 'node:crypto';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoPolicyIntegrityFenceAdapter } from './policy-integrity-fence.mongo.adapter';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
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
 * #6462 Part 4, money rules on a real replica set. The service's two
 * transaction sites, `quarantine` and `release`, each roll back whole when
 * the transaction fails after the write: the cleanup row and the integrity
 * epoch stay as they were. The failure is a plain throw after the write, so
 * the store does not abort it on its own. Two cleanups of one row at once
 * lose no attempt. A journal through a token commits and rolls back with
 * its transaction, and so does one through a caller's session.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const REQUEST = 'cleanup-request-m';
const LEGACY_URL = 'https://legacy.example/money.png';
const LEGACY_ERROR =
  'Legacy/unverified media is retained for explicit reconciliation; automatic deletion is forbidden';
const RELEASE_ERROR =
  'The original media owner command and exact attempt could not be proven; automatic deletion was refused';

function legacyAsset(url: string) {
  const hash = createHash('sha256').update(url).digest('hex');
  return {
    provider: 'legacy-unverified',
    ownership: 'legacy-unverified',
    url,
    object_key: `legacy-reference/${hash}`,
    sha256: hash,
    original_name: `legacy-reference-${hash.slice(0, 16)}`,
  };
}

const OWNED: CommandOwnedStoredMediaAsset = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: 'aggregate-owner-m',
  owner_attempt_token: 'aggregate-attempt-m',
  url: 'https://media.example/categories/money.png',
  bucket: 'media',
  object_key: `categories/aggregate-owner-m/aggregate-attempt-m/${'a'.repeat(64)}.png`,
  sha256: 'a'.repeat(64),
  original_name: 'money.png',
  content_type: 'image/png',
};

/** A transaction port whose runs fail with `failure` after `fn` returns. */
function failingAfterTheWrite(
  inner: TransactionPort,
  failure: Error,
): TransactionPort {
  return {
    run: <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      inner.run(async (tx) => {
        await fn(tx);
        throw failure;
      }),
  } as TransactionPort;
}

describeLocalMongo(
  'PolicyMediaCleanupService transactions on a real MongoDB (#6462 Part 4)',
  () => {
    jest.setTimeout(120_000);
    const database = `policy_cleanup_money_${process.pid}_${Date.now()}`;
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

    function makeFence(
      transactions: TransactionPort = new MongoTransactionAdapter(connection),
    ): PolicyIntegrityFenceService {
      const adapter = new MongoPolicyIntegrityFenceAdapter(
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
      return new PolicyIntegrityFenceService(adapter, adapter, transactions);
    }

    function makeService(
      fence: PolicyIntegrityFenceService = makeFence(),
    ): PolicyMediaCleanupService {
      const registryAdapter = new MongoPolicyMediaAssetRegistryAdapter(
        registries,
        categories,
        offers,
        brands,
      );
      const adapter = new MongoPolicyMediaCleanupAdapter(
        cleanups,
        lifecycles,
        writeCommands,
      );
      return new PolicyMediaCleanupService(
        cleanups as never,
        lifecycles as never,
        writeCommands as never,
        { deleteCommandOwnedStrict: jest.fn() } as never,
        new PolicyMediaAssetRegistryService(registryAdapter, registryAdapter),
        fence,
        adapter,
        adapter,
      );
    }

    async function epoch(): Promise<number | undefined> {
      const marker = await states.collection.findOne({
        key: 'category-integrity',
      });
      return marker?.write_epoch as number | undefined;
    }

    async function cleanupRows(): Promise<Array<Record<string, unknown>>> {
      return cleanups.collection.find({}, { sort: { _id: 1 } }).toArray();
    }

    async function seedRow(
      overrides: Record<string, unknown> = {},
    ): Promise<Types.ObjectId> {
      const id = new Types.ObjectId();
      await cleanups.collection.insertOne({
        _id: id,
        owner_type: 'category',
        owner_id: new Types.ObjectId(),
        request_key: REQUEST,
        payload_hash: 'c'.repeat(64),
        attempt_token: 'cleanup-attempt-m',
        reason: 'replaced-after-commit',
        asset: OWNED,
        status: 'pending',
        attempts: 0,
        reconciliation_required: false,
        worker_token: 'worker-m',
        ...overrides,
      });
      return id;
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
    });

    beforeEach(async () => {
      await Promise.all([
        cleanups.collection.deleteMany({}),
        lifecycles.collection.deleteMany({}),
        writeCommands.collection.deleteMany({}),
        states.collection.deleteMany({}),
      ]);
      await states.collection.insertOne({
        key: 'category-integrity',
        status: 'ready',
        migration_version: 2,
        write_epoch: 0,
      });
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describe('the quarantine transaction', () => {
      it('a failure inside it after the write leaves the row and the epoch unchanged', async () => {
        await seedRow({
          asset: legacyAsset(LEGACY_URL),
          reason: 'offer-replaced',
        });
        const before = await cleanupRows();
        const failure = new Error('a later step in the transaction failed');
        const service = makeService(
          makeFence(
            failingAfterTheWrite(
              new MongoTransactionAdapter(connection),
              failure,
            ),
          ),
        );
        await expect(service.processRequest(REQUEST)).rejects.toBe(failure);
        expect(await cleanupRows()).toEqual(before);
        expect(await epoch()).toBe(0);
      });

      it('commits the held row and the epoch together when nothing fails', async () => {
        const id = await seedRow({
          asset: legacyAsset(LEGACY_URL),
          reason: 'offer-replaced',
        });
        await expect(makeService().processRequest(REQUEST)).resolves.toEqual({
          deleted: 0,
          pending: 1,
        });
        const row = (await cleanupRows()).find((item) =>
          id.equals(item._id as Types.ObjectId),
        );
        expect(row).toMatchObject({
          attempts: 1,
          reconciliation_required: true,
          last_error: LEGACY_ERROR,
        });
        expect(row).not.toHaveProperty('worker_token');
        expect(await epoch()).toBe(1);
      });

      it('two cleanups of one legacy row at once hold it once per read, and lose no attempt', async () => {
        const id = await seedRow({
          asset: legacyAsset(LEGACY_URL),
          reason: 'offer-replaced',
        });
        const service = makeService();
        const results = await Promise.all([
          service.processRequest(REQUEST),
          service.processRequest(REQUEST),
        ]);
        const row = (await cleanupRows()).find((item) =>
          id.equals(item._id as Types.ObjectId),
        );
        const readers = results.reduce(
          (sum, result) => sum + result.pending,
          0,
        );
        // A cleanup that read the row before the other held it quarantines
        // it too; one that read it after finds nothing. Either way every
        // quarantine is one attempt and one epoch, and none is lost.
        expect(readers).toBeGreaterThanOrEqual(1);
        expect(row).toMatchObject({
          attempts: readers,
          reconciliation_required: true,
          last_error: LEGACY_ERROR,
          status: 'pending',
        });
        expect(await epoch()).toBe(readers);
      });
    });

    describe('the release transaction', () => {
      it('a failure inside it after the write leaves the row and the epoch unchanged', async () => {
        await seedRow();
        const before = await cleanupRows();
        const failure = new Error('a later step in the transaction failed');
        const service = makeService(
          makeFence(
            failingAfterTheWrite(
              new MongoTransactionAdapter(connection),
              failure,
            ),
          ),
        );
        await expect(service.processRequest(REQUEST)).rejects.toBe(failure);
        expect(await cleanupRows()).toEqual(before);
        expect(await epoch()).toBe(0);
      });

      it('commits the released row and the epoch together when nothing fails', async () => {
        const id = await seedRow();
        await expect(makeService().processRequest(REQUEST)).resolves.toEqual({
          deleted: 0,
          pending: 1,
        });
        const row = (await cleanupRows()).find((item) =>
          id.equals(item._id as Types.ObjectId),
        );
        expect(row).toMatchObject({
          attempts: 1,
          reconciliation_required: false,
          last_error: RELEASE_ERROR,
        });
        expect(row).not.toHaveProperty('worker_token');
        expect(await epoch()).toBe(1);
      });

      it('two cleanups of one unproven row at once both release it: two attempts, two epochs', async () => {
        const id = await seedRow();
        const service = makeService();
        const results = await Promise.all([
          service.processRequest(REQUEST),
          service.processRequest(REQUEST),
        ]);
        expect(results).toEqual([
          { deleted: 0, pending: 1 },
          { deleted: 0, pending: 1 },
        ]);
        const row = (await cleanupRows()).find((item) =>
          id.equals(item._id as Types.ObjectId),
        );
        expect(row).toMatchObject({
          attempts: 2,
          reconciliation_required: false,
          last_error: RELEASE_ERROR,
        });
        expect(await epoch()).toBe(2);
      });
    });

    describe('the journal write', () => {
      const ownedJournal = {
        owner_type: 'category' as const,
        owner_id: new Types.ObjectId(),
        request_key: 'aggregate-cleanup-m',
        payload_hash: 'b'.repeat(64),
        attempt_token: 'aggregate-cleanup-attempt-m',
        reason: 'replaced-after-commit' as const,
        assets: [OWNED],
      };
      const legacyJournal = {
        owner_type: 'offer' as const,
        owner_id: new Types.ObjectId(),
        request_key: 'offer-cleanup-m',
        attempt_token: 'offer-cleanup-attempt-m',
        reason: 'offer-replaced' as const,
        references: [LEGACY_URL, OWNED],
      };

      it('through a token, commits with the fence mutation', async () => {
        const fence = makeFence();
        const service = makeService(fence);
        const owned = await fence.withIntegrityMutationWithTx((tx) =>
          service.journalCommandOwnedAssets(ownedJournal, tx),
        );
        const legacy = await fence.withIntegrityMutationWithTx((tx) =>
          service.journalLegacyReplacements(legacyJournal, tx),
        );
        expect(owned).toHaveLength(1);
        expect(legacy).toHaveLength(2);
        expect(await cleanupRows()).toHaveLength(3);
        expect(await epoch()).toBe(2);
      });

      it.each([
        ['journalCommandOwnedAssets'],
        ['journalLegacyReplacements'],
      ] as const)(
        'through a token, %s leaves no row when the mutation throws after it',
        async (method) => {
          const fence = makeFence();
          const service = makeService(fence);
          const failure = new Error('a later step in the mutation failed');
          await expect(
            fence.withIntegrityMutationWithTx(async (tx) => {
              const rows =
                method === 'journalCommandOwnedAssets'
                  ? await service.journalCommandOwnedAssets(ownedJournal, tx)
                  : await service.journalLegacyReplacements(legacyJournal, tx);
              expect(rows.length).toBeGreaterThan(0);
              throw failure;
            }),
          ).rejects.toBe(failure);
          expect(await cleanupRows()).toEqual([]);
          expect(await epoch()).toBe(0);
        },
      );

      it.each([
        ['journalCommandOwnedAssets'],
        ['journalLegacyReplacements'],
      ] as const)(
        "through a caller's session, %s leaves no row when the caller throws after it",
        async (method) => {
          const fence = makeFence();
          const service = makeService(fence);
          const failure = new Error('the caller failed after the journal');
          await expect(
            fence.withIntegrityMutation(async (session) => {
              const rows =
                method === 'journalCommandOwnedAssets'
                  ? await service.journalCommandOwnedAssets(
                      ownedJournal,
                      session,
                    )
                  : await service.journalLegacyReplacements(
                      legacyJournal,
                      session,
                    );
              expect(rows.length).toBeGreaterThan(0);
              throw failure;
            }),
          ).rejects.toBe(failure);
          expect(await cleanupRows()).toEqual([]);
          expect(await epoch()).toBe(0);
        },
      );

      it('two journals of one asset at once through tokens leave one row', async () => {
        const fence = makeFence();
        const service = makeService(fence);
        const [left, right] = await Promise.all([
          fence.withIntegrityMutationWithTx((tx) =>
            service.journalCommandOwnedAssets(ownedJournal, tx),
          ),
          fence.withIntegrityMutationWithTx((tx) =>
            service.journalCommandOwnedAssets(ownedJournal, tx),
          ),
        ]);
        const rows = await cleanupRows();
        expect(rows).toHaveLength(1);
        const id = rows[0]._id as Types.ObjectId;
        expect(id.equals((left[0] as { _id: Types.ObjectId })._id)).toBe(true);
        expect(id.equals((right[0] as { _id: Types.ObjectId })._id)).toBe(true);
      });

      it("two journals of one asset at once through callers' sessions leave one row", async () => {
        const fence = makeFence();
        const service = makeService(fence);
        await Promise.all([
          fence.withIntegrityMutation((session) =>
            service.journalCommandOwnedAssets(ownedJournal, session),
          ),
          fence.withIntegrityMutation((session) =>
            service.journalCommandOwnedAssets(ownedJournal, session),
          ),
        ]);
        expect(await cleanupRows()).toHaveLength(1);
      });

      it('two uncertain-upload journals of one reference at once leave one row', async () => {
        const service = makeService();
        const input = {
          owner_type: 'brand' as const,
          owner_id: new Types.ObjectId(),
          request_key: 'brand-upload-m',
          attempt_token: 'brand-upload-attempt-m',
          references: [LEGACY_URL],
        };
        await Promise.all([
          service.journalUncertainUploads(input),
          service.journalUncertainUploads(input),
        ]);
        const rows = await cleanupRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          reason: 'ambiguous-upload',
          reconciliation_required: true,
        });
      });
    });
  },
);
