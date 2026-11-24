import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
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
import type { AggregatePolicyCommandDto } from './dto/aggregate-policy.dto';
import { MongoPolicyAggregateAdapter } from './policy-aggregate.mongo.adapter';
import { PolicyAggregateService } from './policy-aggregate.service';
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
 * #6462 Part 12, the money rules on a real replica set. The five
 * `withIntegrityMutationWithTx` sites of `PolicyAggregateService` (recovery's
 * three, the claim, the compensation) write the save command through the
 * fence's token, so the command write and the integrity epoch commit together
 * or not at all:
 * - each site's write commits with its epoch when the run commits;
 * - a failure after the writer inside the run (the transaction port throws
 *   after `fn` resolved) commits neither: the command and the epoch are as
 *   they were, for each site, and for each write the claim can make (a new
 *   command, an expired or a failed attempt reclaimed, media moved to
 *   compensation, a compensation renewed);
 * - a duplicate request key on the claim's insert ends its run after one
 *   attempt with `DuplicateKeyError`, the claim reads the key again on its
 *   next pass, and nothing of the first run commits.
 * RED: with the adapter's write sending no session (the write without the
 * token), the write commits outside the run and the rollback case of its
 * site fails.
 */

const T0 = new Date('2026-11-23T01:00:00.000Z');

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462c1000000000000${String(100000 + serial).padStart(6, '0')}`,
  );
}

const STATE_ID = oid(1);
const NEW_CATEGORY_ID = oid(11);
const EXISTING_ID = oid(12);
const KEY = 'money-command-key';
const HASH = 'c'.repeat(64);
const ATTEMPT = 'money-attempt-a';

type Row = Record<string, unknown>;

const ASSET = {
  provider: 'r2',
  ownership: 'command-owned',
  owner_key: KEY,
  owner_attempt_token: ATTEMPT,
  url: 'https://media.example/categories/money.png',
  bucket: 'media',
  object_key: 'categories/money/object.png',
  sha256: 'e'.repeat(64),
  original_name: 'money.png',
};

/** The fence's transaction port: throws after `fn` resolved, on run `failOn` (1-based). */
class FailsAfterTheWriter extends TransactionPort {
  runs = 0;

  constructor(
    private readonly inner: TransactionPort,
    private readonly failOn = 1,
  ) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    this.runs += 1;
    const failing = this.runs === this.failOn;
    return this.inner.run(async (tx) => {
      const result = await fn(tx);
      if (failing) throw new Error('the run fails after the writer');
      return result;
    });
  }
}

/** The fence's transaction port, counting the runs and the attempts of `fn`. */
class CountsAttempts extends TransactionPort {
  runs = 0;
  attempts = 0;

  constructor(private readonly inner: TransactionPort) {
    super();
  }

  run<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> {
    this.runs += 1;
    return this.inner.run(async (tx) => {
      this.attempts += 1;
      return fn(tx);
    });
  }
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'the policy save command in the integrity fence, on a real replica set (#6462 Part 12)',
  () => {
    jest.setTimeout(120_000);
    const database = `policy_aggregate_money_${process.pid}_${Date.now()}`;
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
    let adapter: MongoPolicyAggregateAdapter;
    const media = { deleteCommandOwnedStrict: jest.fn(async () => undefined) };

    /** The aggregate service on its real adapters, its fence on `transactions`. */
    async function makeService(
      transactions: TransactionPort = new MongoTransactionAdapter(connection),
    ) {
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
      const fence = new PolicyIntegrityFenceService(
        fenceAdapter,
        fenceAdapter,
        transactions,
      );
      await fence.assertReady();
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
        policies,
        lifecycles,
      );
      const integrity = new CategoryIntegrityService(
        cleanup,
        registry,
        fence,
        integrityStore,
        integrityStore,
        new MongoTransactionAdapter(connection),
      );
      const service = new PolicyAggregateService(
        connection,
        categories,
        policies as never,
        lifecycles as never,
        sources as never,
        {} as never,
        integrity,
        registry,
        cleanup,
        { consumeOnce: () => false } as never,
        () => NEW_CATEGORY_ID,
        adapter,
      );
      return { service, integrity };
    }

    async function seed(rows: { commands?: Row[] } = {}) {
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
      await categories.collection.insertOne({
        _id: EXISTING_ID,
        name: 'Food',
        name_normalized: 'food',
        icon_key: 'food',
        lifecycle_status: 'active',
        revision: 1,
        createdAt: T0,
        updatedAt: T0,
      });
      for (const row of rows.commands ?? []) {
        await lifecycles.collection.insertOne(row);
      }
    }

    const command = (fields: Row = {}): Row => ({
      _id: new Types.ObjectId(),
      request_key: KEY,
      payload_hash: HASH,
      category_id: EXISTING_ID,
      operation: 'aggregate-save',
      status: 'processing',
      attempt_token: ATTEMPT,
      lease_expires_at: new Date(Date.now() - 60_000),
      attempts: 1,
      createdAt: T0,
      updatedAt: T0,
      ...fields,
    });

    /** Every row the fence's run may touch, to compare before and after. */
    async function snapshot() {
      return {
        commands: await lifecycles.collection
          .find({}, { sort: { _id: 1 } })
          .toArray(),
        epoch: (await states.collection.findOne({ _id: STATE_ID }))
          ?.write_epoch,
      };
    }

    const dto = (
      fields: Partial<AggregatePolicyCommandDto> = {},
    ): AggregatePolicyCommandDto => ({
      request_key: KEY,
      category_name: 'Travel Deals',
      icon_key: 'travel',
      policy: JSON.stringify({
        category_id: '__new__',
        terms: { primary_locale: 'en', translations: { en: 'Terms' } },
        banner: { primary_locale: 'en', translations: { en: 'Banner' } },
      }),
      ...fields,
    });

    type Internals = {
      claimCommand(
        dto: AggregatePolicyCommandDto,
        payloadHash: string,
        initialAttemptToken: string,
      ): Promise<Row>;
    };
    const claimWith = (service: PolicyAggregateService) =>
      (service as unknown as Internals).claimCommand(
        dto(),
        HASH,
        'money-attempt-b',
      );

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
      adapter = new MongoPolicyAggregateAdapter(
        connection,
        categories,
        policies,
        lifecycles,
        sources,
      );
      await seed();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      media.deleteCommandOwnedStrict.mockClear();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    const RECOVERY_CASES = [
      [
        ':415, processing with media, moved to compensating',
        { planned_asset: ASSET, upload_state: 'planned' },
      ],
      [':423, processing without media, failed', {}],
      [
        ':446, compensating, renewed',
        {
          status: 'compensating',
          compensation_token: 'money-compensation',
          planned_asset: ASSET,
          upload_state: 'confirmed',
        },
      ],
    ] as const;

    it.each(RECOVERY_CASES)(
      'recovery %s: the write commits with one epoch when the run commits',
      async (_site, fields) => {
        await seed({ commands: [command(fields)] });
        const before = await snapshot();
        const { service } = await makeService();
        // The media cleanup runs its own fenced runs; it is not this site.
        jest
          .spyOn(
            PolicyMediaCleanupService.prototype,
            'compensateLifecycleCommand',
          )
          .mockResolvedValue(false);

        await expect(service.recoverExpiredCommands()).resolves.toBe(1);

        const after = await snapshot();
        expect(after.commands).not.toEqual(before.commands);
        expect(after.epoch).toBe(Number(before.epoch) + 1);
      },
    );

    it.each(RECOVERY_CASES)(
      'recovery %s: a run that fails after the writer leaves the command and the epoch as they were',
      async (_site, fields) => {
        await seed({ commands: [command(fields)] });
        const before = await snapshot();
        const { service } = await makeService(
          new FailsAfterTheWriter(new MongoTransactionAdapter(connection)),
        );

        await expect(service.recoverExpiredCommands()).rejects.toThrow(
          'the run fails after the writer',
        );

        expect(await snapshot()).toEqual(before);
        expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
      },
    );

    const CLAIM_CASES = [
      ['a new command, created', null],
      ['an expired attempt without media, reclaimed', {}],
      [
        'a failed attempt without media, reclaimed',
        { status: 'failed', last_error: 'it failed' },
      ],
      [
        'an expired attempt with media, moved to compensating',
        { planned_asset: ASSET, upload_state: 'planned' },
      ],
      [
        'an expired compensation, renewed',
        {
          status: 'compensating',
          compensation_token: 'money-compensation',
          planned_asset: ASSET,
        },
      ],
    ] as const;

    it.each(CLAIM_CASES)(
      'the claim (:623), %s: the write commits with one epoch when the run commits',
      async (_case, fields) => {
        await seed({ commands: fields ? [command(fields)] : [] });
        const before = await snapshot();
        const transactions = new CountsAttempts(
          new MongoTransactionAdapter(connection),
        );
        const { service } = await makeService(transactions);
        // Stop after the first pass: the compensation is media cleanup.
        jest
          .spyOn(
            PolicyMediaCleanupService.prototype,
            'compensateLifecycleCommand',
          )
          .mockResolvedValue(false);

        await settle(claimWith(service));

        const after = await snapshot();
        expect(after.commands).not.toEqual(before.commands);
        expect(after.epoch).toBe(Number(before.epoch) + 1);
        expect(transactions.runs).toBe(1);
      },
    );

    it.each(CLAIM_CASES)(
      'the claim (:623), %s: a run that fails after the writer leaves every command and the epoch as they were',
      async (_case, fields) => {
        await seed({ commands: fields ? [command(fields)] : [] });
        const before = await snapshot();
        const { service } = await makeService(
          new FailsAfterTheWriter(new MongoTransactionAdapter(connection)),
        );

        await expect(claimWith(service)).rejects.toThrow(
          'the run fails after the writer',
        );

        expect(await snapshot()).toEqual(before);
      },
    );

    it('the compensation (:1113): a save whose commit fails moves its own attempt to compensating, with one more epoch', async () => {
      await seed();
      const { service, integrity } = await makeService();
      jest
        .spyOn(integrity, 'fenceReady')
        .mockRejectedValueOnce(new Error('the commit failed'));
      const compensate = jest
        .spyOn(
          PolicyMediaCleanupService.prototype,
          'compensateLifecycleCommand',
        )
        .mockResolvedValue(true);

      await expect(service.execute(dto())).rejects.toThrow('the commit failed');

      const after = await snapshot();
      expect(after.commands).toEqual([
        expect.objectContaining({
          request_key: KEY,
          status: 'compensating',
          last_error: 'the commit failed',
        }),
      ]);
      // The claim's run and the compensation's run.
      expect(after.epoch).toBe(2);
      expect(compensate).toHaveBeenCalledWith(
        KEY,
        after.commands[0].compensation_token,
      );
    });

    it('the compensation (:1113): a run that fails after the writer leaves the claimed command and the epoch as the claim left them', async () => {
      await seed();
      const transactions = new FailsAfterTheWriter(
        new MongoTransactionAdapter(connection),
        2,
      );
      const { service, integrity } = await makeService(transactions);
      jest
        .spyOn(integrity, 'fenceReady')
        .mockRejectedValueOnce(new Error('the commit failed'));
      let claimed: Awaited<ReturnType<typeof snapshot>> | undefined;
      const claim = jest.spyOn(adapter, 'createCommand');
      jest
        .spyOn(adapter, 'beginCompensation')
        .mockImplementation(async (...args) => {
          claimed = await snapshot();
          return MongoPolicyAggregateAdapter.prototype.beginCompensation.apply(
            adapter,
            args,
          );
        });

      await expect(service.execute(dto())).rejects.toThrow(
        'the run fails after the writer',
      );

      expect(claim).toHaveBeenCalledTimes(1);
      expect(transactions.runs).toBe(2);
      expect(claimed?.commands).toEqual([
        expect.objectContaining({ request_key: KEY, status: 'processing' }),
      ]);
      expect(claimed?.epoch).toBe(1);
      expect(await snapshot()).toEqual(claimed);
    });

    it('a duplicate request key on the claim insert ends its run after one attempt with DuplicateKeyError; the next pass reads the key again and answers 409, and nothing of the first run commits', async () => {
      await seed({
        commands: [
          command({ lease_expires_at: new Date(Date.now() + 60_000) }),
        ],
      });
      const before = await snapshot();
      const transactions = new CountsAttempts(
        new MongoTransactionAdapter(connection),
      );
      const { service } = await makeService(transactions);
      const read = adapter.commandByRequestKey.bind(adapter);
      let stale = true;
      jest
        .spyOn(adapter, 'commandByRequestKey')
        .mockImplementation(async (requestKey, tx) => {
          // The first read in a run misses the stored command, as a read
          // before a rival's insert would.
          if (tx && stale) {
            stale = false;
            return null;
          }
          return read(requestKey, tx);
        });
      const created = jest.spyOn(adapter, 'createCommand');
      const started = Date.now();

      await expect(claimWith(service)).rejects.toThrow(
        'This policy save is still processing',
      );

      expect(created).toHaveBeenCalledTimes(1);
      const duplicate = await created.mock.results[0].value.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(duplicate).toBeInstanceOf(DuplicateKeyError);
      expect(transactions.runs).toBe(2);
      expect(transactions.attempts).toBe(2);
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(await snapshot()).toEqual(before);
    });
  },
);

function settle(run: Promise<unknown>) {
  return run.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
}
