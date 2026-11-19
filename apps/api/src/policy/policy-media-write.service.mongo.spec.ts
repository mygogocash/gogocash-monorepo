import { ConflictException } from '@nestjs/common';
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

    /*
     * #6462 Part 7: the upload confirm (main :195), the committing mark
     * (main :239) and the commit (main :401). The seams are the same model
     * objects, the connection's sessions and the fence, so these tests ran
     * against main's service first.
     */

    /** The writes of these sites, told apart by what they change. */
    const CONFIRM = ({ update }: Write) =>
      update.$set?.['planned_assets.$[planned].upload_state'] === 'confirmed';
    const COMMITTING = ({ update }: Write) =>
      update.$set?.status === 'committing';
    const COMMITTED = ({ update }: Write) =>
      update.$set?.status === 'committed';
    const TOUCH = ({ update, options }: Write) =>
      update.$inc?.revision === 1 && options.upsert === false;

    type Stored = {
      commands: Array<Record<string, unknown>>;
      registry: Array<Record<string, unknown>>;
      epoch: number | undefined;
      offers: Array<Record<string, unknown>>;
    };

    async function stored(): Promise<Stored> {
      return {
        commands: await commandRows(),
        registry: await registryRows(),
        epoch: await epoch(),
        offers: await offers.collection
          .find({}, { sort: { _id: 1 } })
          .toArray(),
      };
    }

    /**
     * The rows as the failure resolution's attempt read begins: after the
     * failed run, before the resolution writes anything. `committingRead`
     * refuses the commit's own committing read with that error.
     */
    function rowsAtTheAttemptRead(
      options: { committingRead?: Error } = {},
    ): () => Stored | undefined {
      let snapshot: Stored | undefined;
      let taking = false;
      const original = writeCommands.findOne as (...args: unknown[]) => unknown;
      jest.spyOn(writeCommands, 'findOne').mockImplementation(((
        ...args: unknown[]
      ) => {
        const [filter = {}] = args as [Record<string, any>?];
        if (options.committingRead && filter.status === 'committing') {
          return refusedQuery(options.committingRead);
        }
        const query = original.apply(writeCommands, args) as QueryLike;
        if (
          taking ||
          filter.attempt_token === undefined ||
          filter.status !== undefined
        ) {
          return query;
        }
        taking = true;
        const exec = query.exec.bind(query);
        query.exec = async (...input: unknown[]) => {
          snapshot = await stored();
          return exec(...input);
        };
        return query;
      }) as never);
      return () => snapshot;
    }

    /** An owner write that inserts the owner in the session it was given. */
    function ownerInsert(after?: Error) {
      return jest.fn(async (_assets: unknown, session: unknown) => {
        await offers.collection.insertOne(
          { _id: OFFER_ID, name: 'owner of the write' },
          { session: session as never },
        );
        if (after) throw after;
        return OWNER;
      });
    }

    describe('#6462 Part 7 sites', () => {
      beforeEach(async () => {
        await offers.collection.deleteMany({});
      });

      describe('site 4: the upload confirm (main :195)', () => {
        it.each(['fails after it', 'refused'] as const)(
          'the confirm %s inside its run: the command stays as the journal wrote it, the epoch is the journal one alone, and the caller gets that error',
          async (how) => {
            const failure =
              how === 'refused'
                ? refusal('the store refused the confirm')
                : new Error('a failure after the confirm');
            onWrite(writeCommands, CONFIRM, failure, how);
            const atRead = rowsAtTheAttemptRead();
            const harness = makeService();

            await expect(harness.service.execute(writeInput())).rejects.toBe(
              failure,
            );

            const journaled = harness.rowsAtPut();
            expect(journaled).toHaveLength(1);
            expect(atRead()?.commands).toEqual(journaled);
            expect(atRead()?.epoch).toBe(1);
            expect(atRead()?.registry).toEqual([
              expect.objectContaining({ state: 'active', revision: 1 }),
            ]);
            expect(harness.compensations()).toBe(1);
          },
        );

        it('the second confirm refused: the first object stays confirmed in its own run, the second stays planned', async () => {
          const refused = refusal('the store refused the second confirm');
          onWrite(writeCommands, CONFIRM, refused, 'refused', 2);
          const atRead = rowsAtTheAttemptRead();
          const harness = makeService();

          await expect(
            harness.service.execute(
              writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
            ),
          ).rejects.toBe(refused);

          const [command] = atRead()?.commands ?? [];
          expect(command).toMatchObject({
            status: 'uploading',
            planned_assets: [
              { role: 'logo', upload_state: 'confirmed' },
              { role: 'banner', upload_state: 'planned' },
            ],
          });
          expect(atRead()?.epoch).toBe(2);
        });
      });

      describe('site 5: the committing mark (main :239)', () => {
        it.each(['fails after it', 'refused'] as const)(
          'the mark %s inside its run: the command stays uploading with its object confirmed, the epoch has no third write, and the caller gets that error',
          async (how) => {
            const failure =
              how === 'refused'
                ? refusal('the store refused the committing mark')
                : new Error('a failure after the committing mark');
            onWrite(writeCommands, COMMITTING, failure, how);
            const atRead = rowsAtTheAttemptRead();
            const harness = makeService();

            await expect(harness.service.execute(writeInput())).rejects.toBe(
              failure,
            );

            const [command] = atRead()?.commands ?? [];
            expect(command).toMatchObject({
              status: 'uploading',
              planned_assets: [{ role: 'logo', upload_state: 'confirmed' }],
            });
            expect(atRead()?.epoch).toBe(2);
            expect(harness.compensations()).toBe(1);
          },
        );
      });

      describe('site 6: the commit (main :401)', () => {
        /** The rows the commit's run leaves when nothing in it commits. */
        function expectNothingCommitted(at: Stored | undefined): void {
          expect(at?.commands).toHaveLength(1);
          expect(at?.commands[0]).toMatchObject({
            status: 'committing',
            planned_assets: [{ role: 'logo', upload_state: 'confirmed' }],
          });
          expect(at?.commands[0]).not.toHaveProperty('response');
          // The journal, the confirm and the committing mark; not the commit.
          expect(at?.epoch).toBe(3);
          // Registered by the journal; the touch did not commit.
          expect(at?.registry).toEqual([
            expect.objectContaining({ state: 'active', revision: 1 }),
          ]);
          // The owner write did not commit.
          expect(at?.offers).toEqual([]);
        }

        it.each(['fails after it', 'refused'] as const)(
          'its claim %s after the touch and the owner write: no owner, no touch and no claim commit, and the caller gets that error',
          async (how) => {
            const failure =
              how === 'refused'
                ? refusal('the store refused the commit claim')
                : new Error('a failure after the commit claim');
            onWrite(writeCommands, COMMITTED, failure, how);
            const atRead = rowsAtTheAttemptRead();
            const commit = ownerInsert();
            const harness = makeService();

            await expect(
              harness.service.execute(writeInput({ commit })),
            ).rejects.toBe(failure);

            expect(commit).toHaveBeenCalledTimes(1);
            expectNothingCommitted(atRead());
            expect(harness.compensations()).toBe(1);
          },
        );

        it('its owner write failing after it inserted the owner: no owner and no touch commit, and the caller gets that error', async () => {
          const failure = new Error('the owner write failed after its insert');
          const atRead = rowsAtTheAttemptRead();
          const commit = ownerInsert(failure);
          const harness = makeService();

          await expect(
            harness.service.execute(writeInput({ commit })),
          ).rejects.toBe(failure);

          expectNothingCommitted(atRead());
        });

        it.each(['fails after it', 'refused'] as const)(
          'its registry touch %s: nothing commits, the owner write never runs, and the caller gets that error',
          async (how) => {
            const failure =
              how === 'refused'
                ? refusal('the store refused the registry touch')
                : new Error('a failure after the registry touch');
            onWrite(registries, TOUCH, failure, how);
            const atRead = rowsAtTheAttemptRead();
            const commit = ownerInsert();
            const harness = makeService();

            await expect(
              harness.service.execute(writeInput({ commit })),
            ).rejects.toBe(failure);

            expect(commit).not.toHaveBeenCalled();
            expectNothingCommitted(atRead());
          },
        );

        it('its committing read refused: nothing commits, no touch and no owner write run, and the caller gets that error', async () => {
          const refused = refusal('the store refused the committing read');
          const atRead = rowsAtTheAttemptRead({ committingRead: refused });
          const touch = jest.spyOn(registries, 'findOneAndUpdate');
          const commit = ownerInsert();
          const harness = makeService();

          await expect(
            harness.service.execute(writeInput({ commit })),
          ).rejects.toBe(refused);

          expect(commit).not.toHaveBeenCalled();
          const touches = touch.mock.calls.filter((args) => {
            const [filter = {}, update = {}, options = {}] = args as [
              Record<string, any>?,
              Record<string, any>?,
              Record<string, any>?,
            ];
            return TOUCH({ filter, update, options });
          });
          expect(touches).toEqual([]);
          expectNothingCommitted(atRead());
        });

        it('the touch of a later object refused: the first touch does not commit either, and the owner write never runs', async () => {
          const refused = refusal('the store refused the second touch');
          onWrite(registries, TOUCH, refused, 'refused', 2);
          const atRead = rowsAtTheAttemptRead();
          const commit = ownerInsert();
          const harness = makeService();

          await expect(
            harness.service.execute(
              writeInput({ commit, uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
            ),
          ).rejects.toBe(refused);

          expect(commit).not.toHaveBeenCalled();
          const at = atRead();
          expect(at?.commands[0]).toMatchObject({ status: 'committing' });
          expect(at?.epoch).toBe(4);
          expect(at?.registry).toEqual([
            expect.objectContaining({ revision: 1 }),
            expect.objectContaining({ revision: 1 }),
          ]);
          expect(at?.offers).toEqual([]);
        });
      });

      describe('no media I/O inside a transaction', () => {
        type MediaCall = {
          call: string;
          openRuns: number;
          inTransaction: number;
        };

        /** Each prepare and Put notes the open runs and sessions in a transaction. */
        function watchMedia(harness: Harness): MediaCall[] {
          const sessions: Array<{ inTransaction(): boolean }> = [];
          const startSession = connection.startSession.bind(connection) as (
            ...args: unknown[]
          ) => Promise<{ inTransaction(): boolean }>;
          jest.spyOn(connection, 'startSession').mockImplementation((async (
            ...args: unknown[]
          ) => {
            const session = await startSession(...args);
            sessions.push(session);
            return session;
          }) as never);
          let open = 0;
          const run = MongoTransactionAdapter.prototype.run;
          jest
            .spyOn(MongoTransactionAdapter.prototype, 'run')
            .mockImplementation(async function counted(
              this: MongoTransactionAdapter,
              fn: (tx: TransactionToken) => Promise<unknown>,
            ) {
              open += 1;
              try {
                return await run.call(this, fn);
              } finally {
                open -= 1;
              }
            } as never);
          const calls: MediaCall[] = [];
          const media = (
            harness.service as unknown as {
              media: Record<string, (...args: unknown[]) => unknown>;
            }
          ).media;
          for (const name of ['prepareCommandOwned', 'putCommandOwned']) {
            const original = media[name];
            jest.spyOn(media, name).mockImplementation(((
              ...args: unknown[]
            ) => {
              calls.push({
                call: name,
                openRuns: open,
                inTransaction: sessions.filter((session) =>
                  session.inTransaction(),
                ).length,
              });
              return original(...args);
            }) as never);
          }
          return calls;
        }

        it.each([
          ['a write of one object that commits', [LOGO_UPLOAD], undefined],
          [
            'a write of two objects that commits',
            [LOGO_UPLOAD, BANNER_UPLOAD],
            undefined,
          ],
          [
            'a write whose Put fails and is compensated',
            [LOGO_UPLOAD],
            new Error('Put response lost'),
          ],
        ] as const)(
          '%s prepares and puts with no run open and no session in a transaction',
          async (_flow, uploads, putFailure) => {
            const harness = makeService({ putFailure });
            const calls = watchMedia(harness);

            await harness.service
              .execute(writeInput({ uploads: [...uploads] }))
              .catch(() => undefined);

            expect(calls.map((call) => call.call)).toEqual([
              ...uploads.map(() => 'prepareCommandOwned'),
              ...(putFailure
                ? ['putCommandOwned']
                : uploads.map(() => 'putCommandOwned')),
            ]);
            for (const call of calls) {
              expect(call).toMatchObject({ openRuns: 0, inTransaction: 0 });
            }
          },
        );
      });

      describe('two callers at once give one outcome (#6462 Part 7)', () => {
        const T0 = new Date('2026-11-18T05:00:00.000Z');

        afterEach(() => {
          jest.useRealTimers();
        });

        /** A two-party barrier: each caller waits there until both are in. */
        function twoParty() {
          let arrived = 0;
          let open!: () => void;
          const allIn = new Promise<void>((resolve) => {
            open = resolve;
          });
          return {
            arrive: async () => {
              arrived += 1;
              if (arrived === 2) open();
              await within(allIn, 'the other caller arriving');
            },
            arrived: () => arrived,
          };
        }

        /**
         * The write waits at the start of its next run whose command
         * matches `when`, before the run opens, until the other caller has
         * read. `reached` resolves when it arrives there, with the row.
         */
        function holdTheWriteAtItsRun(
          when: (row: Record<string, any>) => boolean,
          barrier: { arrive: () => Promise<void> },
        ): Promise<Record<string, any>> {
          let reached!: (row: Record<string, any>) => void;
          const arrived = new Promise<Record<string, any>>((resolve) => {
            reached = resolve;
          });
          let held = false;
          const startSession = connection.startSession.bind(connection) as (
            ...args: unknown[]
          ) => Promise<unknown>;
          jest.spyOn(connection, 'startSession').mockImplementation((async (
            ...args: unknown[]
          ) => {
            if (!held) {
              const row = await writeCommands.collection.findOne({
                request_key: REQUEST_KEY,
              });
              if (row && when(row)) {
                held = true;
                reached(row);
                await barrier.arrive();
              }
            }
            return startSession(...args);
          }) as never);
          return arrived;
        }

        /** The other caller waits after its `method` read that `picks` matches. */
        function holdTheOtherAfterItsRead(
          method: 'find' | 'findOne',
          picks: (filter: Record<string, any>) => boolean,
          barrier: ReturnType<typeof twoParty>,
        ): void {
          let held = false;
          const original = writeCommands[method] as (
            ...args: unknown[]
          ) => unknown;
          jest.spyOn(writeCommands, method).mockImplementation(((
            ...args: unknown[]
          ) => {
            const query = original.apply(writeCommands, args) as QueryLike;
            const [filter = {}] = args as [Record<string, any>?];
            if (held || !picks(filter)) return query;
            held = true;
            const exec = query.exec.bind(query);
            query.exec = async (...input: unknown[]) => {
              const rows = await exec(...input);
              await barrier.arrive();
              return rows;
            };
            return query;
          }) as never);
        }

        const everyPlanConfirmed = (row: Record<string, any>) =>
          row.status === 'uploading' &&
          (row.planned_assets as Array<Record<string, unknown>>).every(
            (plan) => plan.upload_state === 'confirmed',
          );
        const committing = (row: Record<string, any>) =>
          row.status === 'committing';
        const settledOf = (promise: Promise<unknown>) =>
          promise.then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );

        function useFrozenDate(): void {
          jest.useFakeTimers({
            now: T0,
            doNotFake: [
              'hrtime',
              'nextTick',
              'performance',
              'queueMicrotask',
              'setImmediate',
              'clearImmediate',
              'setInterval',
              'clearInterval',
              'setTimeout',
              'clearTimeout',
            ],
          });
        }

        it('the committing mark and a recovery of the same command, its lease run out: one lands, the other changes nothing', async () => {
          useFrozenDate();
          const barrier = twoParty();
          const reached = holdTheWriteAtItsRun(everyPlanConfirmed, barrier);
          holdTheOtherAfterItsRead(
            'find',
            (filter) => filter.status?.$in !== undefined,
            barrier,
          );
          const harness = makeService();

          const writing = settledOf(harness.service.execute(writeInput()));
          await within(reached, 'the write reaching its committing mark');
          jest.setSystemTime(new Date(T0.getTime() + 3 * MINUTE));
          const [written, recovered] = await within(
            Promise.all([writing, harness.service.recoverExpiredCommands()]),
            'both callers',
          );

          expect(barrier.arrived()).toBe(2);
          const [row] = await commandRows();
          if ('value' in written) {
            expect(written.value).toEqual(OWNER);
            expect(recovered).toBe(0);
            expect(harness.compensations()).toBe(0);
            expect(row).toMatchObject({ status: 'committed' });
          } else {
            expect(written.error).toBeInstanceOf(ConflictException);
            expect((written.error as Error).message).toBe(
              'Media write was not fully uploaded',
            );
            expect(recovered).toBe(1);
            expect(harness.compensations()).toBe(1);
            expect(row).toMatchObject({ status: 'failed' });
          }
        });

        it('the commit and a recovery of the same command, its lease run out: one lands, the other changes nothing', async () => {
          useFrozenDate();
          const barrier = twoParty();
          const reached = holdTheWriteAtItsRun(committing, barrier);
          holdTheOtherAfterItsRead(
            'find',
            (filter) => filter.status?.$in !== undefined,
            barrier,
          );
          const harness = makeService();

          const writing = settledOf(harness.service.execute(writeInput()));
          await within(reached, 'the write reaching its commit');
          jest.setSystemTime(new Date(T0.getTime() + 3 * MINUTE));
          const [written, recovered] = await within(
            Promise.all([writing, harness.service.recoverExpiredCommands()]),
            'both callers',
          );

          expect(barrier.arrived()).toBe(2);
          const [row] = await commandRows();
          if ('value' in written) {
            expect(written.value).toEqual(OWNER);
            expect(recovered).toBe(0);
            expect(harness.compensations()).toBe(0);
            expect(row).toMatchObject({ status: 'committed' });
          } else {
            expect(written.error).toBeInstanceOf(ConflictException);
            expect((written.error as Error).message).toBe(
              'Media write attempt is no longer owned',
            );
            expect(recovered).toBe(1);
            expect(harness.compensations()).toBe(1);
            expect(row).toMatchObject({ status: 'failed' });
          }
        });

        it('the commit and a failure resolution of the same attempt: one lands, the other changes nothing', async () => {
          const barrier = twoParty();
          const reached = holdTheWriteAtItsRun(committing, barrier);
          holdTheOtherAfterItsRead(
            'findOne',
            (filter) =>
              filter.attempt_token !== undefined && filter.status === undefined,
            barrier,
          );
          const harness = makeService();
          const resolver = harness.service as unknown as Resolver;
          const input = writeInput();
          const failure = new Error('a failure the other caller resolves');

          const writing = settledOf(harness.service.execute(input));
          const row = await within(reached, 'the write reaching its commit');
          const [written, resolved] = await within(
            Promise.all([
              writing,
              settledOf(
                resolver.resolveFailure(
                  input,
                  row.attempt_token as string,
                  failure,
                ),
              ),
            ]),
            'both callers',
          );

          expect(barrier.arrived()).toBe(2);
          expect(resolved).toEqual({ error: failure });
          const [after] = await commandRows();
          if ('value' in written) {
            expect(written.value).toEqual(OWNER);
            expect(harness.compensations()).toBe(0);
            expect(after).toMatchObject({ status: 'committed' });
          } else {
            expect(written.error).toBeInstanceOf(ConflictException);
            expect((written.error as Error).message).toBe(
              'Media write attempt is no longer owned',
            );
            expect(harness.compensations()).toBe(1);
            expect(after).toMatchObject({ status: 'failed' });
          }
        });

        /*
         * The same pairs with the order forced: the other caller runs to
         * its end while the write waits before its run, then the write
         * goes on and must change nothing. A guard dropped from the write
         * shows here on every run; the overlap above shows it only when
         * the other caller wins.
         */

        /** A gate the test opens once the other caller has finished. */
        function gate() {
          let open!: () => void;
          const opened = new Promise<void>((resolve) => {
            open = resolve;
          });
          return {
            arrive: () => within(opened, 'the other caller finishing'),
            open: () => open(),
          };
        }

        it('a recovery claims the command first: the committing mark, held until then, changes nothing', async () => {
          useFrozenDate();
          const after = gate();
          const reached = holdTheWriteAtItsRun(everyPlanConfirmed, after);
          const harness = makeService();

          const writing = settledOf(harness.service.execute(writeInput()));
          await within(reached, 'the write reaching its committing mark');
          jest.setSystemTime(new Date(T0.getTime() + 3 * MINUTE));
          await expect(harness.service.recoverExpiredCommands()).resolves.toBe(
            1,
          );
          after.open();
          const written = await within(writing, 'the write');

          expect(written).toEqual({ error: expect.any(ConflictException) });
          expect((written as { error: Error }).error.message).toBe(
            'Media write was not fully uploaded',
          );
          expect(harness.compensations()).toBe(1);
          const [row] = await commandRows();
          expect(row).toMatchObject({ status: 'failed' });
        });

        it('a recovery claims the command first: the commit, held until then, changes nothing', async () => {
          useFrozenDate();
          const after = gate();
          const reached = holdTheWriteAtItsRun(committing, after);
          const commit = ownerInsert();
          const harness = makeService();

          const writing = settledOf(
            harness.service.execute(writeInput({ commit })),
          );
          await within(reached, 'the write reaching its commit');
          jest.setSystemTime(new Date(T0.getTime() + 3 * MINUTE));
          await expect(harness.service.recoverExpiredCommands()).resolves.toBe(
            1,
          );
          after.open();
          const written = await within(writing, 'the write');

          expect(written).toEqual({ error: expect.any(ConflictException) });
          expect((written as { error: Error }).error.message).toBe(
            'Media write attempt is no longer owned',
          );
          expect(commit).not.toHaveBeenCalled();
          expect(harness.compensations()).toBe(1);
          const [row] = await commandRows();
          expect(row).toMatchObject({ status: 'failed' });
        });

        it('a failure resolution of the same attempt claims it first: the commit, held until then, changes nothing', async () => {
          const after = gate();
          const reached = holdTheWriteAtItsRun(committing, after);
          const commit = ownerInsert();
          const harness = makeService();
          const resolver = harness.service as unknown as Resolver;
          const input = writeInput({ commit });
          const failure = new Error('a failure the other caller resolves');

          const writing = settledOf(harness.service.execute(input));
          const row = await within(reached, 'the write reaching its commit');
          await expect(
            resolver.resolveFailure(
              input,
              row.attempt_token as string,
              failure,
            ),
          ).rejects.toBe(failure);
          after.open();
          const written = await within(writing, 'the write');

          expect(written).toEqual({ error: expect.any(ConflictException) });
          expect((written as { error: Error }).error.message).toBe(
            'Media write attempt is no longer owned',
          );
          expect(commit).not.toHaveBeenCalled();
          expect(harness.compensations()).toBe(1);
          const [after1] = await commandRows();
          expect(after1).toMatchObject({ status: 'failed' });
        });
      });
    });
  },
);
