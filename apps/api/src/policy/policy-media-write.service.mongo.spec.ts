import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { MEDIA_FOLDER, type MediaFolder } from 'src/media/media-folders.config';
import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';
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
import { MongoPolicyMediaWriteAdapter } from './policy-media-write.mongo.adapter';
import {
  PolicyMediaWriteService,
  type PolicyMediaWriteInput,
} from './policy-media-write.service';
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
 * #6462 Part 6, the money tests of `PolicyMediaWriteService` on a real
 * replica set. Its three transaction sites are the expired-command
 * recovery claim (main `:283`), the pre-Put journal (main `:373`) and the
 * failure-resolution claim (main `:520`).
 *
 * Each site has two kinds of rollback test:
 *   - a plain throw inside the run after the site's writes;
 *   - each write of the site refused on its own (#6773 review L-2), at the
 *     Mongoose model object that the service held before the move and the
 *     adapter holds after it. The caller gets that error (`toBe`).
 * In both, nothing the run wrote is committed: no command, no registry row,
 * no claim, and the integrity epoch stays as it was.
 *
 * Each lease claim also has a race: two callers at once give one outcome.
 * Both are held after the read they make outside the transaction (the stale
 * list for the recovery, the owned read for the failure resolution) until
 * both have read, so the overlap is forced on every run (#6773 review L-3).
 *
 * The seams are model objects and the fence's transaction port, which the
 * service before and after the move both use, so the same file ran against
 * main's service and runs against the moved one with only `makeService`
 * changed.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const MINUTE = 60_000;
const OFFER_ID = new Types.ObjectId('646260000000000000000a03');
const REQUEST_KEY = `offer-update:${OFFER_ID.toHexString()}:money`;
const PAYLOAD_HASH = '5'.repeat(64);
const SHA_BY_ROLE: Record<string, string> = {
  logo: 'a'.repeat(64),
  banner: 'b'.repeat(64),
};

type Owner = { owner_id: string };
const OWNER: Owner = { owner_id: OFFER_ID.toHexString() };

function file(name: string): Express.Multer.File {
  return {
    fieldname: name,
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: 4,
    buffer: Buffer.from(name),
  } as unknown as Express.Multer.File;
}

const LOGO_UPLOAD = {
  role: 'logo',
  file: file('logo.png'),
  folder: MEDIA_FOLDER.BRANDS,
};
const BANNER_UPLOAD = {
  role: 'banner',
  file: file('banner.png'),
  folder: MEDIA_FOLDER.BRAND_BANNERS,
};

function plannedAsset(
  ownerKey: string,
  attemptToken: string,
  folder: string,
  originalName: string,
): CommandOwnedStoredMediaAsset {
  const role = ownerKey.slice(ownerKey.lastIndexOf(':') + 1);
  const sha = SHA_BY_ROLE[role] ?? '9'.repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: attemptToken,
    url: `https://media.example/${folder}/${ownerKey}/${originalName}`,
    bucket: 'media',
    object_key: `${folder}/${ownerKey}/${sha}.png`,
    sha256: sha,
    original_name: originalName,
    content_type: 'image/png',
  };
}

/** A write the store refused: it carries a store code. */
function refusal(message: string): Error {
  return Object.assign(new Error(message), { code: 121 });
}

type Write = {
  filter: Record<string, any>;
  update: Record<string, any>;
  options: Record<string, any>;
};

/** What a query gives back when the store refuses it before it is sent. */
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

type QueryLike = { exec: (...args: unknown[]) => Promise<unknown> };

/**
 * The `nth` `findOneAndUpdate` on `model` that `picks` matches either is
 * refused with `failure` before it is sent, or is sent and then fails with
 * `failure` after the store answered it (a throw inside the run after the
 * write). Every other write goes to the store.
 */
function onWrite(
  model: Model<any>,
  picks: (write: Write) => boolean,
  failure: Error,
  how: 'refused' | 'fails after it',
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
      if (seen === nth) {
        if (how === 'refused') return refusedQuery(failure);
        const query = original.apply(model, args) as QueryLike;
        const exec = query.exec.bind(query);
        query.exec = async (...input: unknown[]) => {
          await exec(...input);
          throw failure;
        };
        return query;
      }
    }
    return original.apply(model, args);
  }) as never);
}

/** The command insert is refused, or is sent and then fails. */
function onCreate(
  model: Model<any>,
  failure: Error,
  how: 'refused' | 'fails after it',
): void {
  const original = model.create as (...args: unknown[]) => Promise<unknown>;
  jest.spyOn(model, 'create').mockImplementation((async (
    ...args: unknown[]
  ) => {
    if (how === 'refused') throw failure;
    await original.apply(model, args);
    throw failure;
  }) as never);
}

/** The writes each site sends, told apart by what they change. */
const CLAIM = ({ update }: Write) => update.$set?.status === 'compensating';
const REGISTRY_UPSERT = ({ options }: Write) => options.upsert === true;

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
 * Each `method` read on `model` that `picks` matches answers only when
 * `parties` callers have read: the overlap a race test needs, forced on
 * every run. The read itself goes to the store first.
 */
function holdAfterRead(
  model: Model<any>,
  method: 'find' | 'findOne',
  picks: (filter: Record<string, any>) => boolean,
  parties = 2,
): { arrived: () => number } {
  let arrived = 0;
  let open!: () => void;
  const allIn = new Promise<void>((resolve) => {
    open = resolve;
  });
  const original = model[method] as (...args: unknown[]) => unknown;
  jest.spyOn(model, method).mockImplementation(((...args: unknown[]) => {
    const query = original.apply(model, args) as QueryLike;
    const [filter = {}] = args as [Record<string, any>?];
    if (!picks(filter)) return query;
    const exec = query.exec.bind(query);
    query.exec = async (...input: unknown[]) => {
      const rows = await exec(...input);
      arrived += 1;
      if (arrived === parties) open();
      await within(allIn, 'the other caller reading');
      return rows;
    };
    return query;
  }) as never);
  return { arrived: () => arrived };
}

/** A transaction port whose runs fail with `failure` after `fn` returns. */
function failingAfterTheRun(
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

/** The private failure resolution, which two callers race on. */
type Resolver = {
  resolveFailure(
    input: PolicyMediaWriteInput<Owner>,
    attemptToken: string,
    failure: unknown,
  ): Promise<Owner>;
};

describeLocalMongo(
  'PolicyMediaWriteService transactions on a real MongoDB (#6462 Part 6)',
  () => {
    jest.setTimeout(120_000);
    const database = `policy_media_write_money_${process.pid}_${Date.now()}`;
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

    type Harness = {
      service: PolicyMediaWriteService;
      /** How many compensations the service started. */
      compensations: () => number;
      /** How many Puts the service sent. */
      puts: () => number;
      /** The command rows when the first Put began. */
      rowsAtPut: () => Array<Record<string, unknown>> | undefined;
    };

    /**
     * The service on its port. #6462 Part 6 changed only this construction:
     * the same tests ran against main's service first.
     */
    function makeService(
      options: { fence?: PolicyIntegrityFenceService; putFailure?: Error } = {},
    ): Harness {
      const fence = options.fence ?? makeFence();
      let puts = 0;
      let rowsAtPut: Array<Record<string, unknown>> | undefined;
      const media = {
        prepareCommandOwned: async (
          upload: Express.Multer.File,
          folder: MediaFolder,
          ownerKey: string,
          attemptToken: string,
        ): Promise<PreparedCommandOwnedUpload> => ({
          file: upload,
          access: 'public',
          asset: plannedAsset(
            ownerKey,
            attemptToken,
            folder,
            upload.originalname,
          ),
        }),
        putCommandOwned: async (
          upload: PreparedCommandOwnedUpload,
        ): Promise<CommandOwnedStoredMediaAsset> => {
          puts += 1;
          if (puts === 1) rowsAtPut = await commandRows();
          if (options.putFailure) throw options.putFailure;
          return upload.asset;
        },
        deleteCommandOwnedStrict: async () => undefined,
      };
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
      const compensate = jest.spyOn(cleanup, 'compensateMediaWriteCommand');
      const service = new PolicyMediaWriteService(
        connection,
        writeCommands as never,
        media as never,
        registry,
        cleanup,
        fence,
        new MongoPolicyMediaWriteAdapter(writeCommands),
        new MongoTransactionAdapter(connection),
      );
      return {
        service,
        compensations: () => compensate.mock.calls.length,
        puts: () => puts,
        rowsAtPut: () => rowsAtPut,
      };
    }

    function writeInput(
      overrides: Partial<PolicyMediaWriteInput<Owner>> = {},
    ): PolicyMediaWriteInput<Owner> {
      return {
        requestKey: REQUEST_KEY,
        payloadHash: PAYLOAD_HASH,
        ownerType: 'offer',
        ownerId: OFFER_ID,
        operation: 'offer-update',
        uploads: [LOGO_UPLOAD],
        commit: jest.fn(async () => OWNER),
        readCommittedOwner: jest.fn(async () => OWNER),
        ...overrides,
      };
    }

    function expiredCommand(
      overrides: Record<string, unknown> = {},
    ): Record<string, unknown> {
      return {
        _id: new Types.ObjectId(),
        request_key: REQUEST_KEY,
        payload_hash: PAYLOAD_HASH,
        owner_type: 'offer',
        owner_id: OFFER_ID,
        operation: 'offer-update',
        status: 'uploading',
        attempt_token: 'attempt-expired',
        lease_expires_at: new Date(Date.now() - MINUTE),
        attempts: 1,
        planned_assets: [],
        createdAt: new Date(Date.now() - 10 * MINUTE),
        updatedAt: new Date(Date.now() - 10 * MINUTE),
        ...overrides,
      };
    }

    async function epoch(): Promise<number | undefined> {
      const marker = await states.collection.findOne({
        key: 'category-integrity',
      });
      return marker?.write_epoch as number | undefined;
    }

    async function commandRows(): Promise<Array<Record<string, unknown>>> {
      return writeCommands.collection.find({}, { sort: { _id: 1 } }).toArray();
    }

    async function registryRows(): Promise<Array<Record<string, unknown>>> {
      return registries.collection.find({}, { sort: { _id: 1 } }).toArray();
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
        writeCommands.collection.deleteMany({}),
        registries.collection.deleteMany({}),
        cleanups.collection.deleteMany({}),
        states.collection.deleteMany({}),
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

    describe('site 1: the expired-command recovery claim (main :283)', () => {
      it('a failure inside its run after the claim leaves the command and the epoch as they were, and compensates nothing', async () => {
        await writeCommands.collection.insertOne(expiredCommand());
        const before = await commandRows();
        const epochBefore = await epoch();
        const failure = new Error('a failure after the recovery claim');
        const harness = makeService({
          fence: makeFence(
            failingAfterTheRun(
              new MongoTransactionAdapter(connection),
              failure,
            ),
          ),
        });

        await expect(harness.service.recoverExpiredCommands()).rejects.toBe(
          failure,
        );

        expect(await commandRows()).toEqual(before);
        expect(await epoch()).toBe(epochBefore);
        expect(harness.compensations()).toBe(0);
      });

      it('its write refused inside the run leaves the command and the epoch as they were, and compensates nothing', async () => {
        await writeCommands.collection.insertOne(expiredCommand());
        const before = await commandRows();
        const epochBefore = await epoch();
        const refused = refusal('the store refused the recovery claim');
        onWrite(writeCommands, CLAIM, refused, 'refused');
        const harness = makeService();

        await expect(harness.service.recoverExpiredCommands()).rejects.toBe(
          refused,
        );

        expect(await commandRows()).toEqual(before);
        expect(await epoch()).toBe(epochBefore);
        expect(harness.compensations()).toBe(0);
      });
    });

    describe('site 2: the pre-Put journal (main :373)', () => {
      async function expectNothingJournaled(
        harness: Harness,
        epochBefore: number | undefined,
      ): Promise<void> {
        expect(await commandRows()).toEqual([]);
        expect(await registryRows()).toEqual([]);
        expect(await epoch()).toBe(epochBefore);
        expect(harness.puts()).toBe(0);
      }

      it('a failure after the command and both registry rows leaves no command, no registry row and the epoch as it was, and puts nothing', async () => {
        const epochBefore = await epoch();
        const failure = new Error('a failure after the journal writes');
        onWrite(registries, REGISTRY_UPSERT, failure, 'fails after it', 2);
        const harness = makeService();

        await expect(
          harness.service.execute(
            writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
          ),
        ).rejects.toBe(failure);

        await expectNothingJournaled(harness, epochBefore);
      });

      it('a failure after the command insert of a write with no upload leaves no command and the epoch as it was, and commits no owner', async () => {
        const epochBefore = await epoch();
        const failure = new Error('a failure after the command insert');
        onCreate(writeCommands, failure, 'fails after it');
        const input = writeInput({ operation: 'offer-create', uploads: [] });
        const harness = makeService();

        await expect(harness.service.execute(input)).rejects.toBe(failure);

        await expectNothingJournaled(harness, epochBefore);
        expect(input.commit).not.toHaveBeenCalled();
      });

      it('the command insert refused leaves no command, no registry row and the epoch as it was', async () => {
        const epochBefore = await epoch();
        const refused = refusal('the store refused the command insert');
        onCreate(writeCommands, refused, 'refused');
        const harness = makeService();

        await expect(
          harness.service.execute(
            writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
          ),
        ).rejects.toBe(refused);

        await expectNothingJournaled(harness, epochBefore);
      });

      it.each([1, 2])(
        'registry row %i of 2 refused leaves no command, no registry row and the epoch as it was',
        async (nth) => {
          const epochBefore = await epoch();
          const refused = refusal(`the store refused registry row ${nth}`);
          onWrite(registries, REGISTRY_UPSERT, refused, 'refused', nth);
          const harness = makeService();

          await expect(
            harness.service.execute(
              writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
            ),
          ).rejects.toBe(refused);

          await expectNothingJournaled(harness, epochBefore);
        },
      );
    });

    describe('site 3: the failure-resolution claim (main :520)', () => {
      it('a failure inside its run after the claim leaves the command as the journal wrote it, and compensates nothing', async () => {
        const epochBefore = await epoch();
        const failure = new Error('a failure after the resolution claim');
        const harness = makeService({
          fence: makeFence(
            failingAfterTheRun(
              new MongoTransactionAdapter(connection),
              failure,
            ),
          ),
          putFailure: new Error('Put response lost'),
        });

        await expect(harness.service.execute(writeInput())).rejects.toBe(
          failure,
        );

        const journaled = harness.rowsAtPut();
        expect(journaled).toHaveLength(1);
        expect(journaled?.[0]).toMatchObject({ status: 'uploading' });
        expect(await commandRows()).toEqual(journaled);
        // The journal's epoch write committed; the claim's did not.
        expect(await epoch()).toBe((epochBefore ?? 0) + 1);
        expect(harness.compensations()).toBe(0);
      });

      it('its write refused inside the run leaves the command as the journal wrote it, and compensates nothing', async () => {
        const epochBefore = await epoch();
        const refused = refusal('the store refused the resolution claim');
        onWrite(writeCommands, CLAIM, refused, 'refused');
        const harness = makeService({
          putFailure: new Error('Put response lost'),
        });

        await expect(harness.service.execute(writeInput())).rejects.toBe(
          refused,
        );

        const journaled = harness.rowsAtPut();
        expect(journaled).toHaveLength(1);
        expect(await commandRows()).toEqual(journaled);
        expect(await epoch()).toBe((epochBefore ?? 0) + 1);
        expect(harness.compensations()).toBe(0);
      });
    });

    describe('two callers at once give one outcome', () => {
      it('two recoveries of one expired command at once: one claims and compensates it, the other claims nothing', async () => {
        await writeCommands.collection.insertOne(expiredCommand());
        const held = holdAfterRead(
          writeCommands,
          'find',
          (filter) => filter.status?.$in !== undefined,
        );
        const harness = makeService();

        const recovered = await within(
          Promise.all([
            harness.service.recoverExpiredCommands(),
            harness.service.recoverExpiredCommands(),
          ]),
          'both recoveries',
        );

        expect(held.arrived()).toBe(2);
        expect([...recovered].sort()).toEqual([0, 1]);
        expect(harness.compensations()).toBe(1);
        const [row] = await commandRows();
        expect(row).toMatchObject({ status: 'failed' });
      });

      it('two resolutions of one failed attempt at once: one claims and compensates it, the other only rethrows', async () => {
        await writeCommands.collection.insertOne(
          expiredCommand({
            attempt_token: 'attempt-race',
            lease_expires_at: new Date(Date.now() + 2 * MINUTE),
          }),
        );
        const held = holdAfterRead(
          writeCommands,
          'findOne',
          (filter) =>
            filter.attempt_token !== undefined && filter.status === undefined,
        );
        const harness = makeService();
        const resolver = harness.service as unknown as Resolver;
        const failure = new Error('Put response lost');
        const input = writeInput();

        const outcomes = await within(
          Promise.allSettled([
            resolver.resolveFailure(input, 'attempt-race', failure),
            resolver.resolveFailure(input, 'attempt-race', failure),
          ]),
          'both resolutions',
        );

        expect(held.arrived()).toBe(2);
        expect(outcomes).toEqual([
          { status: 'rejected', reason: failure },
          { status: 'rejected', reason: failure },
        ]);
        expect(harness.compensations()).toBe(1);
        const [row] = await commandRows();
        expect(row).toMatchObject({ status: 'failed' });
      });
    });
  },
);
