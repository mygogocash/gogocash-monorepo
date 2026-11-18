import { createHash } from 'node:crypto';

import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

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
 * the transaction fails after the write, and when the write itself is
 * refused: the cleanup row and the integrity epoch stay as they were. The
 * first failure is a plain throw after the write, so the store does not
 * abort it on its own. Two cleanups of one row at once, each held after its
 * read until both have read, lose no attempt. A journal through a token
 * commits and rolls back with its transaction, and so does one through a
 * caller's session.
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

/**
 * #6462 Part 5: a cleanup row proven by a committed lifecycle command, an
 * object a media write command planned, a second one, and one a policy
 * lifecycle command planned. Each compensating command is its own owner
 * proof.
 */
function ownedBy(
  ownerKey: string,
  attempt: string,
  name: string,
  sha: string,
  folder: string,
): CommandOwnedStoredMediaAsset {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: attempt,
    url: `https://media.example/${folder}/${name}`,
    bucket: 'media',
    object_key: `${folder}/${ownerKey}/${attempt}/${sha}.png`,
    sha256: sha,
    original_name: name,
    content_type: 'image/png',
  };
}
const WRITE_KEY = 'offer-write-m';
const WRITE_TOKEN = 'compensation-w-m';
const LIFECYCLE_KEY = 'aggregate-save-m';
const LIFECYCLE_TOKEN = 'compensation-l-m';
const OWNED_W = ownedBy(
  WRITE_KEY,
  'attempt-w-m',
  'w-money.png',
  '1'.repeat(64),
  'brand-banners',
);
const OWNED_W2 = ownedBy(
  WRITE_KEY,
  'attempt-w-m',
  'w2-money.png',
  '5'.repeat(64),
  'brand-banners',
);
const OWNED_L = ownedBy(
  LIFECYCLE_KEY,
  'attempt-l-m',
  'l-money.png',
  '2'.repeat(64),
  'categories',
);

/** A write the store refused: it carries a store code. */
function refusal(message: string): Error {
  return Object.assign(new Error(message), { code: 121 });
}

type Write = {
  filter: Record<string, any>;
  update: Record<string, any>;
  options: Record<string, any>;
};

/** What a `findOneAndUpdate` gives back when the store refuses it before it is sent. */
function refusedQuery(failure: Error): Record<string, unknown> {
  const rejected = () => Promise.reject(failure);
  const query: Record<string, unknown> = {};
  Object.assign(query, {
    session: () => query,
    lean: () => query,
    exec: rejected,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => rejected().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      rejected().catch(onRejected),
  });
  return query;
}

/**
 * The `nth` write on `model` that `picks` matches is refused with `failure`;
 * every other write goes to the store. The model object is the one the
 * service held before #6462 Part 5 and the adapter holds after it.
 */
function refuseWrite(
  model: Model<any>,
  picks: (write: Write) => boolean,
  failure: Error,
  nth = 1,
): void {
  const original = model.findOneAndUpdate as (...args: unknown[]) => unknown;
  let seen = 0;
  jest.spyOn(model, 'findOneAndUpdate').mockImplementation(((
    ...args: unknown[]
  ) => {
    const [filter = {}, update = {}, options = {}] = args as [
      Record<string, any>?,
      Record<string, any>?,
      Record<string, any>?,
    ];
    if (picks({ filter, update, options })) {
      seen += 1;
      if (seen === nth) return refusedQuery(failure);
    }
    return original.apply(model, args);
  }) as never);
}

/** The writes each transaction site sends, told apart by what they change. */
const JOURNAL = ({ options }: Write) => options.upsert === true;
const WORKER_CLAIM = ({ update }: Write) =>
  update.$set?.worker_token !== undefined;
const UNTRACKED_HOLD = ({ update }: Write) =>
  update.$set?.reconciliation_required === true && update.$unset === undefined;
const REFERENCE_NOTE = ({ update }: Write) =>
  String(update.$set?.last_error ?? '').startsWith(
    'Media is still globally referenced',
  );
const CLEANUP_FINISH = ({ update }: Write) => update.$set?.status === 'deleted';
const CLEANUP_RELEASE = ({ filter, update }: Write) =>
  filter.worker_token !== undefined && update.$set?.status === undefined;
const COMMAND_FAIL = ({ update }: Write) => update.$set?.status === 'failed';
const REGISTRY_CLAIM = ({ update }: Write) =>
  update.$set?.state === 'deleting' && update.$set?.delete_token !== undefined;
const REGISTRY_FINISH = ({ update }: Write) => update.$set?.state === 'deleted';
const REGISTRY_FAILURE = ({ update }: Write) =>
  update.$set?.state === 'deleting' && update.$set?.last_error !== undefined;
// #6462 Part 4's two sites: each counts an attempt and lifts any worker
// claim, and only the quarantine holds the row for an operator.
const QUARANTINE = ({ update }: Write) =>
  update.$inc !== undefined &&
  update.$unset !== undefined &&
  update.$set?.reconciliation_required === true;
const RELEASE = ({ update }: Write) =>
  update.$inc !== undefined &&
  update.$unset !== undefined &&
  update.$set?.reconciliation_required === undefined;

/**
 * Counts the writes on `model` that `picks` matches. Every write still goes
 * to the store.
 */
function countWrites(
  model: Model<any>,
  picks: (write: Write) => boolean,
): () => number {
  const original = model.findOneAndUpdate as (...args: unknown[]) => unknown;
  let count = 0;
  jest.spyOn(model, 'findOneAndUpdate').mockImplementation(((
    ...args: unknown[]
  ) => {
    const [filter = {}, update = {}, options = {}] = args as [
      Record<string, any>?,
      Record<string, any>?,
      Record<string, any>?,
    ];
    if (picks({ filter, update, options })) count += 1;
    return original.apply(model, args);
  }) as never);
  return () => count;
}

/** `promise`, or a rejection naming what did not happen within 30 s. */
function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${what} did not happen within 30 s`)),
        30_000,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * A port whose `pendingForRequest` answers only when `parties` callers have
 * read: the overlap a race test needs, forced on every run.
 */
function holdingPendingReads<P extends object>(
  port: P,
  parties = 2,
): { port: P; arrived: () => number } {
  let arrived = 0;
  let open!: () => void;
  const allIn = new Promise<void>((resolve) => {
    open = resolve;
  });
  const wrapped = new Proxy(port, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== 'function') return value;
      if (property !== 'pendingForRequest') return value.bind(target);
      return async (...args: unknown[]) => {
        const rows = await (
          value as (...input: unknown[]) => Promise<unknown>
        ).apply(target, args);
        arrived += 1;
        if (arrived === parties) open();
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          allIn,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error('the other caller never read')),
              30_000,
            );
          }),
        ]).finally(() => clearTimeout(timer));
        return rows;
      };
    },
  });
  return { port: wrapped, arrived: () => arrived };
}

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
      options: {
        media?: { deleteCommandOwnedStrict: unknown };
        wrapPort?: (
          port: MongoPolicyMediaCleanupAdapter,
        ) => MongoPolicyMediaCleanupAdapter;
      } = {},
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
        (options.media ?? { deleteCommandOwnedStrict: jest.fn() }) as never,
        new PolicyMediaAssetRegistryService(registryAdapter, registryAdapter),
        fence,
        options.wrapPort ? options.wrapPort(adapter) : adapter,
        adapter,
      );
    }

    /**
     * The service with each caller held after its pending read until both
     * have read (#6784 review M-1, #6773 L-3): the overlap a race test
     * needs, on every run.
     */
    function makeRacingService(): {
      service: PolicyMediaCleanupService;
      arrived: () => number;
    } {
      let arrived = () => 0;
      const service = makeService(makeFence(), {
        wrapPort: (port) => {
          const held = holdingPendingReads(port);
          arrived = held.arrived;
          return held.port;
        },
      });
      return { service, arrived: () => arrived() };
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
        registries.collection.deleteMany({}),
        categories.collection.deleteMany({}),
        offers.collection.deleteMany({}),
        brands.collection.deleteMany({}),
      ]);
      await states.collection.insertOne({
        key: 'category-integrity',
        status: 'ready',
        migration_version: 2,
        write_epoch: 0,
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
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

      // #6784 review M-1 (#6773 L-2): a service that swallowed this failure
      // inside the run would commit the epoch alone.
      it('its write refused inside the transaction leaves the row and the epoch unchanged, and the caller gets its error', async () => {
        await seedRow({
          asset: legacyAsset(LEGACY_URL),
          reason: 'offer-replaced',
        });
        const before = await cleanupRows();
        const refused = refusal('the store refused the quarantine');
        refuseWrite(cleanups, QUARANTINE, refused);
        await expect(makeService().processRequest(REQUEST)).rejects.toBe(
          refused,
        );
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
        const { service, arrived } = makeRacingService();
        const results = await Promise.all([
          service.processRequest(REQUEST),
          service.processRequest(REQUEST),
        ]);
        // Both read the row before either held it, so both quarantine it:
        // two attempts and two epochs, none lost.
        expect(arrived()).toBe(2);
        expect(results).toEqual([
          { deleted: 0, pending: 1 },
          { deleted: 0, pending: 1 },
        ]);
        const row = (await cleanupRows()).find((item) =>
          id.equals(item._id as Types.ObjectId),
        );
        expect(row).toMatchObject({
          attempts: 2,
          reconciliation_required: true,
          last_error: LEGACY_ERROR,
          status: 'pending',
        });
        expect(await epoch()).toBe(2);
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

      // #6784 review M-1 (#6773 L-2): as the quarantine's.
      it('its write refused inside the transaction leaves the row and the epoch unchanged, and the caller gets its error', async () => {
        await seedRow();
        const before = await cleanupRows();
        const refused = refusal('the store refused the release');
        refuseWrite(cleanups, RELEASE, refused);
        await expect(makeService().processRequest(REQUEST)).rejects.toBe(
          refused,
        );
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
        const { service, arrived } = makeRacingService();
        const results = await Promise.all([
          service.processRequest(REQUEST),
          service.processRequest(REQUEST),
        ]);
        // Both read the row before either released it.
        expect(arrived()).toBe(2);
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

    // #6462 Part 5: the seven transaction sites of the two compensations and
    // the worker's claim, finish and failure release. Each site rolls back
    // whole when the run throws after its writes, and when one of its writes
    // is itself refused; the strict media delete runs with no transaction
    // open; and two callers at once give one outcome, with the overlap forced.
    describe('#6462 Part 5: the compensations and the worker transactions', () => {
      const REQUEST_5 = 'cleanup-request-p5';
      const UNTRACKED_ERROR =
        'Media registry ownership is untracked; automatic deletion is forbidden';
      let sessions: ClientSession[];

      beforeEach(() => {
        sessions = [];
        const original = connection.startSession.bind(connection) as (
          ...args: unknown[]
        ) => Promise<ClientSession>;
        jest.spyOn(connection, 'startSession').mockImplementation((async (
          ...args: unknown[]
        ) => {
          const session = await original(...args);
          sessions.push(session);
          return session;
        }) as never);
      });

      afterEach(() => {
        jest.restoreAllMocks();
      });

      type Stored = Record<string, Array<Record<string, any>>>;

      /** Every row the cleanup can touch, read outside any transaction. */
      async function stored(): Promise<Stored> {
        const all = (model: Model<any>) =>
          model.collection.find({}, { sort: { _id: 1 } }).toArray();
        return {
          cleanups: await all(cleanups),
          registry: await all(registries),
          lifecycles: await all(lifecycles),
          writeCommands: await all(writeCommands),
          states: await all(states),
        };
      }

      const model = (
        name: 'cleanups' | 'registries' | 'writeCommands' | 'lifecycles',
      ): Model<any> =>
        ({ cleanups, registries, writeCommands, lifecycles })[name];

      type MediaCall = {
        url: string;
        folder: unknown;
        openRuns: number;
        inTransaction: number;
        registryState: unknown;
      };

      /**
       * The service on a counting transaction port: `failAt` makes that run
       * throw `failure` after `fn` returns, and `snapshotAt` keeps the rows as
       * that run begins. The media stand-in notes, for each strict delete, how
       * many runs are open, how many sessions are in a transaction, and the
       * registry row's state.
       */
      function harness(
        options: {
          failAt?: number;
          failure?: Error;
          snapshotAt?: number;
          media?: (call: number) => Promise<void>;
          wrapPort?: (
            port: MongoPolicyMediaCleanupAdapter,
          ) => MongoPolicyMediaCleanupAdapter;
        } = {},
      ) {
        const inner = new MongoTransactionAdapter(connection);
        let runs = 0;
        let open = 0;
        let snapshot: Stored | undefined;
        const transactions = {
          run: async <T>(
            fn: (tx: TransactionToken) => Promise<T>,
          ): Promise<T> => {
            runs += 1;
            const run = runs;
            if (run === options.snapshotAt) snapshot = await stored();
            open += 1;
            try {
              return await inner.run(async (tx) => {
                const value = await fn(tx);
                if (run === options.failAt) throw options.failure;
                return value;
              });
            } finally {
              open -= 1;
            }
          },
        } as TransactionPort;
        const mediaCalls: MediaCall[] = [];
        const media = {
          deleteCommandOwnedStrict: async (
            asset: CommandOwnedStoredMediaAsset,
            folder: unknown,
          ) => {
            const registry = await registries.collection.findOne({
              url: asset.url,
            });
            mediaCalls.push({
              url: asset.url,
              folder,
              openRuns: open,
              inTransaction: sessions.filter((session) =>
                session.inTransaction(),
              ).length,
              registryState: registry?.state,
            });
            if (options.media) await options.media(mediaCalls.length);
          },
        };
        const service = makeService(makeFence(transactions), {
          media,
          wrapPort: options.wrapPort,
        });
        return {
          service,
          mediaCalls,
          runs: () => runs,
          snapshot: () => snapshot,
        };
      }

      function registryOf(asset: CommandOwnedStoredMediaAsset) {
        return {
          url_hash: createHash('sha256').update(asset.url).digest('hex'),
          url: asset.url,
          state: 'active',
          revision: 1,
          provider: 'r2',
          ownership: 'command-owned',
          owner_key: asset.owner_key,
          owner_attempt_token: asset.owner_attempt_token,
          bucket: asset.bucket,
          object_key: asset.object_key,
          content_sha256: asset.sha256,
          original_name: asset.original_name,
          content_type: asset.content_type,
        };
      }

      /** A compensating media write command that planned `assets`. */
      async function seedMediaWrite(
        assets: CommandOwnedStoredMediaAsset[],
        tracked: boolean,
      ): Promise<void> {
        await writeCommands.collection.insertOne({
          request_key: WRITE_KEY,
          payload_hash: '3'.repeat(64),
          owner_type: 'offer',
          owner_id: new Types.ObjectId(),
          operation: 'offer-update',
          status: 'compensating',
          attempt_token: 'attempt-w-m',
          compensation_token: WRITE_TOKEN,
          lease_expires_at: new Date(Date.now() + 60_000),
          attempts: 1,
          planned_assets: assets.map((asset, index) => ({
            role: `role-${index}`,
            folder: 'brand-banners',
            asset,
            upload_state: 'planned',
          })),
        });
        if (!tracked) return;
        for (const asset of assets) {
          await registries.collection.insertOne(registryOf(asset));
        }
      }

      /** A compensating lifecycle command, with or without a planned object. */
      async function seedLifecycle(
        planned: boolean,
        tracked: boolean,
      ): Promise<void> {
        await lifecycles.collection.insertOne({
          request_key: LIFECYCLE_KEY,
          payload_hash: '4'.repeat(64),
          category_id: new Types.ObjectId(),
          operation: 'aggregate-save',
          status: 'compensating',
          attempt_token: 'attempt-l-m',
          compensation_token: LIFECYCLE_TOKEN,
          compensation_claimed_at: new Date(),
          lease_expires_at: new Date(Date.now() + 60_000),
          attempts: 1,
          ...(planned
            ? { upload_state: 'confirmed', planned_asset: OWNED_L }
            : {}),
        });
        if (planned && tracked) {
          await registries.collection.insertOne(registryOf(OWNED_L));
        }
      }

      /** A pending row whose object a committed lifecycle command planned. */
      async function seedProvenRow(
        registry: 'tracked' | 'untracked' | 'referenced',
      ): Promise<void> {
        await cleanups.collection.insertOne({
          owner_type: 'category',
          owner_id: new Types.ObjectId(),
          request_key: REQUEST_5,
          payload_hash: 'c'.repeat(64),
          attempt_token: 'cleanup-attempt-p5',
          reason: 'replaced-after-commit',
          asset: OWNED,
          status: 'pending',
          attempts: 0,
          reconciliation_required: false,
        });
        await lifecycles.collection.insertOne({
          request_key: OWNED.owner_key,
          payload_hash: 'd'.repeat(64),
          category_id: new Types.ObjectId(),
          operation: 'aggregate-save',
          status: 'committed',
          attempt_token: OWNED.owner_attempt_token,
          attempts: 1,
          upload_state: 'confirmed',
          planned_asset: OWNED,
        });
        if (registry === 'untracked') return;
        await registries.collection.insertOne(registryOf(OWNED));
        if (registry === 'referenced') {
          await offers.collection.insertOne({ logo: OWNED.url });
        }
      }

      const compensateWrite = (h: ReturnType<typeof harness>) =>
        h.service.compensateMediaWriteCommand(WRITE_KEY, WRITE_TOKEN);
      const compensateLifecycle = (h: ReturnType<typeof harness>) =>
        h.service.compensateLifecycleCommand(LIFECYCLE_KEY, LIFECYCLE_TOKEN);

      describe('rollback: a failure inside each transaction leaves nothing written', () => {
        describe("site 1: compensateMediaWriteCommand's journal (main :457)", () => {
          it('a throw after its writes leaves nothing written', async () => {
            await seedMediaWrite([OWNED_W, OWNED_W2], true);
            const before = await stored();
            const thrown = new Error('a later step in the journal failed');
            const h = harness({ failAt: 1, failure: thrown });
            await expect(compensateWrite(h)).rejects.toBe(thrown);
            expect(h.runs()).toBe(1);
            expect(await stored()).toEqual(before);
          });

          it.each([1, 2])(
            'journal write %i of 2 refused leaves nothing written, and the caller gets its error',
            async (nth) => {
              await seedMediaWrite([OWNED_W, OWNED_W2], true);
              const before = await stored();
              const refused = refusal('the store refused the journal');
              refuseWrite(cleanups, JOURNAL, refused, nth);
              const h = harness();
              await expect(compensateWrite(h)).rejects.toBe(refused);
              expect(h.runs()).toBe(1);
              expect(await stored()).toEqual(before);
            },
          );
        });

        // One tracked object: the journal (run 1), the claim (2) and the
        // finish (3) commit, so the fail mark is run 4.
        describe("site 2: compensateMediaWriteCommand's fail mark (main :484)", () => {
          it('a throw after its write leaves the command compensating, and the earlier runs stand', async () => {
            await seedMediaWrite([OWNED_W], true);
            const thrown = new Error('a later step in the fail mark failed');
            const h = harness({ failAt: 4, failure: thrown, snapshotAt: 4 });
            await expect(compensateWrite(h)).rejects.toBe(thrown);
            expect(h.runs()).toBe(4);
            expect(await stored()).toEqual(h.snapshot());
            expect(h.snapshot()!.writeCommands[0]).toMatchObject({
              status: 'compensating',
              compensation_token: WRITE_TOKEN,
            });
            expect(h.snapshot()!.cleanups[0]).toMatchObject({
              status: 'deleted',
            });
          });

          it('its write refused leaves the command compensating, and the caller gets its error', async () => {
            await seedMediaWrite([OWNED_W], true);
            const refused = refusal('the store refused the fail mark');
            refuseWrite(writeCommands, COMMAND_FAIL, refused);
            const h = harness({ snapshotAt: 4 });
            await expect(compensateWrite(h)).rejects.toBe(refused);
            expect(h.runs()).toBe(4);
            expect(await stored()).toEqual(h.snapshot());
          });
        });

        describe("site 3: compensateLifecycleCommand's journal (main :508)", () => {
          it('a throw after its writes leaves nothing written', async () => {
            await seedLifecycle(true, true);
            const before = await stored();
            const thrown = new Error('a later step in the journal failed');
            const h = harness({ failAt: 1, failure: thrown });
            await expect(compensateLifecycle(h)).rejects.toBe(thrown);
            expect(h.runs()).toBe(1);
            expect(await stored()).toEqual(before);
          });

          it('its journal write refused leaves nothing written, and the caller gets its error', async () => {
            await seedLifecycle(true, true);
            const before = await stored();
            const refused = refusal('the store refused the journal');
            refuseWrite(cleanups, JOURNAL, refused);
            const h = harness();
            await expect(compensateLifecycle(h)).rejects.toBe(refused);
            expect(h.runs()).toBe(1);
            expect(await stored()).toEqual(before);
          });
        });

        // As site 2: the fail mark is run 4.
        describe("site 4: compensateLifecycleCommand's fail mark (main :542)", () => {
          it('a throw after its write leaves the command compensating with its planned object, and the earlier runs stand', async () => {
            await seedLifecycle(true, true);
            const thrown = new Error('a later step in the fail mark failed');
            const h = harness({ failAt: 4, failure: thrown, snapshotAt: 4 });
            await expect(compensateLifecycle(h)).rejects.toBe(thrown);
            expect(h.runs()).toBe(4);
            expect(await stored()).toEqual(h.snapshot());
            expect(h.snapshot()!.lifecycles[0]).toMatchObject({
              status: 'compensating',
              compensation_token: LIFECYCLE_TOKEN,
              upload_state: 'confirmed',
              planned_asset: OWNED_L,
            });
          });

          it('its write refused leaves the command compensating, and the caller gets its error', async () => {
            await seedLifecycle(true, true);
            const refused = refusal('the store refused the fail mark');
            refuseWrite(lifecycles, COMMAND_FAIL, refused);
            const h = harness({ snapshotAt: 4 });
            await expect(compensateLifecycle(h)).rejects.toBe(refused);
            expect(h.runs()).toBe(4);
            expect(await stored()).toEqual(h.snapshot());
          });
        });

        describe("site 5: the worker's claim (main :625)", () => {
          it.each(['tracked', 'untracked', 'referenced'] as const)(
            'a throw after its writes (registry %s) leaves nothing written and deletes nothing',
            async (registry) => {
              await seedProvenRow(registry);
              const before = await stored();
              const thrown = new Error('a later step in the claim failed');
              const h = harness({ failAt: 1, failure: thrown });
              await expect(h.service.processRequest(REQUEST_5)).rejects.toBe(
                thrown,
              );
              expect(h.runs()).toBe(1);
              expect(await stored()).toEqual(before);
              expect(h.mediaCalls).toEqual([]);
            },
          );

          it.each([
            ['the registry claim', 'tracked', 'registries', REGISTRY_CLAIM],
            ['the worker claim', 'tracked', 'cleanups', WORKER_CLAIM],
            ['the untracked hold', 'untracked', 'cleanups', UNTRACKED_HOLD],
            ['the reference note', 'referenced', 'cleanups', REFERENCE_NOTE],
          ] as const)(
            '%s refused leaves nothing written, deletes nothing, and the caller gets its error',
            async (_write, registry, collection, picks) => {
              await seedProvenRow(registry);
              const before = await stored();
              const refused = refusal('the store refused the claim');
              refuseWrite(model(collection), picks, refused);
              const h = harness();
              await expect(h.service.processRequest(REQUEST_5)).rejects.toBe(
                refused,
              );
              expect(h.runs()).toBe(1);
              expect(await stored()).toEqual(before);
              expect(h.mediaCalls).toEqual([]);
            },
          );
        });

        // The finish is run 2. Its failure is caught: the failure release
        // (run 3) records it, so the finish's own writes must be gone.
        describe("site 6: the worker's finish (main :679)", () => {
          async function expectReleasedWith(message: string): Promise<void> {
            const after = await stored();
            expect(after.registry[0]).toMatchObject({
              state: 'deleting',
              revision: 3,
              last_error: message,
            });
            expect(after.registry[0]).not.toHaveProperty('delete_token');
            expect(after.registry[0]).not.toHaveProperty('deleted_at');
            expect(after.cleanups[0]).toMatchObject({
              status: 'pending',
              attempts: 1,
              last_error: message,
            });
            expect(after.cleanups[0]).not.toHaveProperty('worker_token');
            expect(after.cleanups[0]).not.toHaveProperty('deleted_at');
            expect(after.states[0]).toMatchObject({ write_epoch: 2 });
          }

          it('a throw after its writes rolls the finish back, and the failure release records the throw', async () => {
            await seedProvenRow('tracked');
            const thrown = new Error('a later step in the finish failed');
            const h = harness({ failAt: 2, failure: thrown });
            await expect(h.service.processRequest(REQUEST_5)).resolves.toEqual({
              deleted: 0,
              pending: 1,
            });
            expect(h.runs()).toBe(3);
            expect(h.mediaCalls).toHaveLength(1);
            await expectReleasedWith(thrown.message);
          });

          it.each([
            ['the registry finish', 'registries', REGISTRY_FINISH],
            ['the cleanup finish', 'cleanups', CLEANUP_FINISH],
          ] as const)(
            '%s refused rolls the finish back, and the failure release records its error',
            async (_write, collection, picks) => {
              await seedProvenRow('tracked');
              const refused = refusal('the store refused the finish');
              refuseWrite(model(collection), picks, refused);
              const h = harness();
              await expect(
                h.service.processRequest(REQUEST_5),
              ).resolves.toEqual({ deleted: 0, pending: 1 });
              expect(h.runs()).toBe(3);
              await expectReleasedWith(refused.message);
            },
          );
        });

        // The strict delete throws, so the failure release is run 2.
        describe("site 7: the worker's failure release (main :703)", () => {
          const deleteFails = async () => {
            throw new Error('R2 refused the delete');
          };

          it('a throw after its writes leaves the claim as it stood', async () => {
            await seedProvenRow('tracked');
            const thrown = new Error('a later step in the release failed');
            const h = harness({
              failAt: 2,
              failure: thrown,
              snapshotAt: 2,
              media: deleteFails,
            });
            await expect(h.service.processRequest(REQUEST_5)).rejects.toBe(
              thrown,
            );
            expect(h.runs()).toBe(2);
            expect(await stored()).toEqual(h.snapshot());
            expect(h.snapshot()!.cleanups[0].worker_token).toEqual(
              expect.any(String),
            );
            expect(h.snapshot()!.registry[0]).toMatchObject({
              state: 'deleting',
              revision: 2,
            });
          });

          it.each([
            ['the registry failure mark', 'registries', REGISTRY_FAILURE],
            ['the cleanup release', 'cleanups', CLEANUP_RELEASE],
          ] as const)(
            '%s refused leaves the claim as it stood, and the caller gets its error',
            async (_write, collection, picks) => {
              await seedProvenRow('tracked');
              const refused = refusal('the store refused the release');
              refuseWrite(model(collection), picks, refused);
              const h = harness({ snapshotAt: 2, media: deleteFails });
              await expect(h.service.processRequest(REQUEST_5)).rejects.toBe(
                refused,
              );
              expect(h.runs()).toBe(2);
              expect(await stored()).toEqual(h.snapshot());
            },
          );
        });
      });

      describe('no media I/O inside a transaction', () => {
        it.each([
          [
            'a cleanup that deletes',
            () => seedProvenRow('tracked'),
            (h: ReturnType<typeof harness>) =>
              h.service.processRequest(REQUEST_5),
            false,
          ],
          [
            'a cleanup whose delete fails',
            () => seedProvenRow('tracked'),
            (h: ReturnType<typeof harness>) =>
              h.service.processRequest(REQUEST_5),
            true,
          ],
          [
            'a media write compensation',
            () => seedMediaWrite([OWNED_W, OWNED_W2], true),
            compensateWrite,
            false,
          ],
          [
            'a lifecycle compensation',
            () => seedLifecycle(true, true),
            compensateLifecycle,
            false,
          ],
        ] as const)(
          '%s deletes with no run open and no session in a transaction, after its claim committed',
          async (_flow, seed, run, deleteFails) => {
            await seed();
            const h = harness(
              deleteFails
                ? {
                    media: async () => {
                      throw new Error('R2 refused the delete');
                    },
                  }
                : {},
            );
            await run(h);
            expect(h.mediaCalls.length).toBeGreaterThan(0);
            for (const call of h.mediaCalls) {
              expect(call).toMatchObject({
                openRuns: 0,
                inTransaction: 0,
                registryState: 'deleting',
              });
            }
          },
        );
      });

      describe('two callers at once give one outcome', () => {
        /** The service with both callers held after their pending read. */
        function racing(media?: (call: number) => Promise<void>) {
          let held:
            | { port: MongoPolicyMediaCleanupAdapter; arrived: () => number }
            | undefined;
          const h = harness({
            wrapPort: (port) => {
              held = holdingPendingReads(port);
              return held.port;
            },
            media,
          });
          return { ...h, arrived: () => held?.arrived() ?? 0 };
        }

        /**
         * Two `start` calls at once, held after their pending read, with the
         * first strict delete also held until the other call has finished
         * (#6784 review L-1). The winner's claim has committed and its finish
         * has not, so the other call's claim run meets the winner's active
         * registry delete lease, and only that lease can refuse it. Answers
         * the other call's result, every row as it stood while the delete
         * was held, both results, and the registry claims sent.
         */
        async function raceThroughTheClaimWindow<T>(
          start: (h: ReturnType<typeof racing>) => Promise<T>,
        ) {
          let resume!: () => void;
          const deleteHeld = new Promise<void>((resolve) => {
            resume = resolve;
          });
          let reached!: () => void;
          const firstInDelete = new Promise<void>((resolve) => {
            reached = resolve;
          });
          const claimsSent = countWrites(registries, REGISTRY_CLAIM);
          const h = racing(async (call) => {
            if (call !== 1) return;
            reached();
            await deleteHeld;
          });
          const calls = [start(h), start(h)];
          let other: T;
          let whileHeld: Stored;
          try {
            await within(firstInDelete, 'a strict delete');
            // The winner is held in its delete, so the first call to settle
            // is the other one.
            other = await within(
              Promise.race(calls),
              'the other call finishing while the delete was held',
            );
            whileHeld = await stored();
          } finally {
            resume();
          }
          const results = await Promise.all(calls);
          return { h, other, whileHeld, results, claims: claimsSent() };
        }

        it('two compensations of one media write command at once: one fail mark lands, the other finds its fence gone', async () => {
          await seedMediaWrite([], false);
          const h = racing();
          const results = await Promise.all([
            compensateWrite(h),
            compensateWrite(h),
          ]);
          expect(h.arrived()).toBe(2);
          expect([...results].sort()).toEqual([false, true]);
          const after = await stored();
          expect(after.writeCommands).toHaveLength(1);
          expect(after.writeCommands[0]).toMatchObject({ status: 'failed' });
          expect(after.writeCommands[0]).not.toHaveProperty(
            'compensation_token',
          );
          expect(after.states[0]).toMatchObject({ write_epoch: 4 });
        });

        it('two compensations of one lifecycle command at once: one fail mark lands, the other finds its fence gone', async () => {
          await seedLifecycle(false, false);
          const h = racing();
          const results = await Promise.all([
            compensateLifecycle(h),
            compensateLifecycle(h),
          ]);
          expect(h.arrived()).toBe(2);
          expect([...results].sort()).toEqual([false, true]);
          const after = await stored();
          expect(after.lifecycles).toHaveLength(1);
          expect(after.lifecycles[0]).toMatchObject({ status: 'failed' });
          expect(after.lifecycles[0]).not.toHaveProperty('compensation_token');
          expect(after.states[0]).toMatchObject({ write_epoch: 4 });
        });

        /**
         * The row and the registry as the winner's claim left them: the other
         * call held nothing, noted nothing and counted no attempt, and the
         * registry still holds the winner's token.
         */
        function expectClaimedByTheWinner(rows: Stored): void {
          expect(rows.cleanups).toHaveLength(1);
          expect(rows.registry).toHaveLength(1);
          expect(rows.registry[0]).toMatchObject({
            state: 'deleting',
            revision: 2,
            delete_token: expect.any(String),
          });
          expect(rows.cleanups[0]).toMatchObject({
            status: 'pending',
            attempts: 1,
            reconciliation_required: false,
            worker_token: rows.registry[0].delete_token,
          });
          expect(rows.cleanups[0]).not.toHaveProperty('last_error');
        }

        it('two compensations of one media write command with a planned object at once journal it once and delete it once', async () => {
          await seedMediaWrite([OWNED_W], true);
          const race = await raceThroughTheClaimWindow(compensateWrite);
          expect(race.h.arrived()).toBe(2);
          // The other compensation met the winner's lease and was refused
          // busy: it sent no registry claim, so its cleanup stayed pending
          // and it left the command compensating. Its claim run committed
          // the fourth epoch while the winner was held.
          expect(race.other).toBe(false);
          expect(race.claims).toBe(1);
          expectClaimedByTheWinner(race.whileHeld);
          expect(race.whileHeld.writeCommands[0]).toMatchObject({
            status: 'compensating',
            compensation_token: WRITE_TOKEN,
          });
          expect(race.whileHeld.states[0]).toMatchObject({ write_epoch: 4 });
          expect([...race.results].sort()).toEqual([false, true]);
          expect(race.h.mediaCalls).toHaveLength(1);
          const after = await stored();
          expect(after.cleanups).toHaveLength(1);
          expect(after.cleanups[0]).toMatchObject({
            status: 'deleted',
            attempts: 1,
          });
          expect(after.writeCommands[0]).toMatchObject({ status: 'failed' });
        });

        it('two cleanups of one untracked row at once both hold it: two attempts, none lost', async () => {
          await seedProvenRow('untracked');
          const h = racing();
          const results = await Promise.all([
            h.service.processRequest(REQUEST_5),
            h.service.processRequest(REQUEST_5),
          ]);
          expect(h.arrived()).toBe(2);
          expect(results).toEqual([
            { deleted: 0, pending: 1 },
            { deleted: 0, pending: 1 },
          ]);
          const after = await stored();
          expect(after.cleanups[0]).toMatchObject({
            status: 'pending',
            attempts: 2,
            reconciliation_required: true,
            last_error: UNTRACKED_ERROR,
          });
          expect(after.states[0]).toMatchObject({ write_epoch: 2 });
        });

        it('two cleanups of one referenced row at once both note it: two attempts, none lost', async () => {
          await seedProvenRow('referenced');
          const h = racing();
          const results = await Promise.all([
            h.service.processRequest(REQUEST_5),
            h.service.processRequest(REQUEST_5),
          ]);
          expect(h.arrived()).toBe(2);
          expect(results).toEqual([
            { deleted: 0, pending: 1 },
            { deleted: 0, pending: 1 },
          ]);
          const after = await stored();
          expect(after.cleanups[0]).toMatchObject({
            status: 'pending',
            attempts: 2,
            reconciliation_required: false,
            last_error:
              'Media is still globally referenced (1); automatic deletion was refused',
          });
          expect(after.registry[0]).toMatchObject({
            state: 'active',
            revision: 1,
          });
          expect(after.states[0]).toMatchObject({ write_epoch: 2 });
        });

        it('two cleanups of one tracked row at once: one claims and deletes it, the other is refused', async () => {
          await seedProvenRow('tracked');
          const race = await raceThroughTheClaimWindow((h) =>
            h.service.processRequest(REQUEST_5),
          );
          expect(race.h.arrived()).toBe(2);
          // The other cleanup met the winner's lease and was refused busy:
          // it sent no registry claim and wrote nothing to the row. Its
          // claim run committed the second epoch while the winner was held.
          expect(race.other).toEqual({ deleted: 0, pending: 1 });
          expect(race.claims).toBe(1);
          expectClaimedByTheWinner(race.whileHeld);
          expect(race.whileHeld.states[0]).toMatchObject({ write_epoch: 2 });
          expect(race.results.map((result) => result.deleted).sort()).toEqual([
            0, 1,
          ]);
          expect(race.h.mediaCalls).toHaveLength(1);
          const after = await stored();
          expect(after.cleanups[0]).toMatchObject({
            status: 'deleted',
            attempts: 1,
          });
          expect(after.registry[0]).toMatchObject({
            state: 'deleted',
            revision: 3,
          });
        });

        it.each([
          ['finishes', false],
          ['fails its delete and releases the row', true],
        ] as const)(
          'a worker whose lease ran out changes nothing after a second worker that %s',
          async (_second, secondFails) => {
            await seedProvenRow('tracked');
            let resume!: () => void;
            const held = new Promise<void>((resolve) => {
              resume = resolve;
            });
            let reached!: () => void;
            const firstInDelete = new Promise<void>((resolve) => {
              reached = resolve;
            });
            const h = harness({
              media: async (call) => {
                if (call === 1) {
                  reached();
                  await held;
                  return;
                }
                if (secondFails)
                  throw new Error('R2 refused the second delete');
              },
            });
            const first = h.service.processRequest(REQUEST_5);
            await firstInDelete;
            // The first worker's registry lease runs out while its delete is
            // still in flight, so a second worker may claim the object.
            await registries.collection.updateOne(
              { url: OWNED.url },
              {
                $set: { delete_lease_expires_at: new Date(Date.now() - 1_000) },
              },
            );
            const second = await h.service.processRequest(REQUEST_5);
            const afterSecond = await stored();
            resume();
            await expect(first).rejects.toThrow(
              'Media registry failure fence was lost',
            );
            expect(second).toEqual(
              secondFails
                ? { deleted: 0, pending: 1 }
                : { deleted: 1, pending: 0 },
            );
            expect(h.mediaCalls).toHaveLength(2);
            expect(await stored()).toEqual(afterSecond);
            expect(afterSecond.cleanups[0]).toMatchObject(
              secondFails
                ? {
                    status: 'pending',
                    attempts: 2,
                    last_error: 'R2 refused the second delete',
                  }
                : { status: 'deleted', attempts: 2 },
            );
            expect(afterSecond.cleanups[0]).not.toHaveProperty('worker_token');
          },
        );
      });
    });
  },
);
