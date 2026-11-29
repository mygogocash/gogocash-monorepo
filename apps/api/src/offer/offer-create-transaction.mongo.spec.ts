import { createHash } from 'node:crypto';

import { ConflictException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  MongoTransactionAdapter,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';
import { MongoCategoryIntegrityAdapter } from 'src/policy/category-integrity.mongo.adapter';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { MongoPolicyIntegrityFenceAdapter } from 'src/policy/policy-integrity-fence.mongo.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  PolicyIntegrityFenceService,
} from 'src/policy/policy-integrity-fence.service';
import { MongoPolicyMediaAssetRegistryAdapter } from 'src/policy/policy-media-asset-registry.mongo.adapter';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { MongoPolicyMediaCleanupAdapter } from 'src/policy/policy-media-cleanup.mongo.adapter';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { MongoPolicyMediaWriteAdapter } from 'src/policy/policy-media-write.mongo.adapter';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import {
  PolicyCategorySource,
  PolicyCategorySourceSchema,
} from 'src/policy/schemas/policy-category-source.schema';
import {
  PolicyIntegrityState,
  PolicyIntegrityStateSchema,
} from 'src/policy/schemas/policy-integrity-state.schema';
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from 'src/policy/schemas/policy-lifecycle-command.schema';
import {
  PolicyMediaAssetRegistry,
  PolicyMediaAssetRegistrySchema,
} from 'src/policy/schemas/policy-media-asset-registry.schema';
import {
  PolicyMediaCleanup,
  PolicyMediaCleanupSchema,
} from 'src/policy/schemas/policy-media-cleanup.schema';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandSchema,
} from 'src/policy/schemas/policy-media-write-command.schema';
import { Policy, PolicySchema } from 'src/policy/schemas/policy.schema';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoOfferCreateAdapter } from './offer-create.mongo.adapter';
import { OfferService } from './offer.service';
import { Category, CategorySchema } from './schemas/category.schema';
import { Offer, OfferSchema } from './schemas/offer.schema';
import {
  type LoggedCommand,
  transactionCommandLog,
} from './testing/transaction-command-log';

/**
 * #6463 Part 16 (a money Part): `OfferService.createAdminOffer` on a REAL
 * replica set, with the real category integrity fence (its epoch write opens
 * each fenced run), the real `CategoryIntegrityService`, the real media
 * registry, the real durable media write (`PolicyMediaWriteService`) and its
 * real cleanup journal. Only the object store is a stand-in, and it logs
 * every call. Written before the move and run against main's service first;
 * the seams are the Mongoose model objects (the service held the offer model
 * before the move, the adapter holds it after), so only `makeService` changes
 * with the move.
 *
 * - **The no-upload run** (`withIntegrityMutation` on main,
 *   `offer.service.ts:2011` at `f8209e3b1`): the epoch, the category touch,
 *   each payload URL's registry touch and the offer insert commit together,
 *   and a failure after the insert, or a refused touch, commits none of them.
 * - **The durable media write** (`policyMediaWrite.execute` on main, `:2015`):
 *   the uploaded object is stored before any transaction opens; the commit
 *   run touches it, and `persist` touches every payload URL again, so its
 *   revision rises by 2; a failure after the offer insert commits nothing,
 *   compensates the command and deletes the object; a failure after the
 *   commit run's last write (the command's committed mark), with a request
 *   key alone or with an upload, commits none of that run's writes (the
 *   offer, the category, each touch, the epoch, the mark), and the command
 *   fails; a transient failure after the offer insert runs the commit again
 *   and commits once; a replay answers the owner read.
 * - **A duplicate key** on the offer insert, in either run, reaches the caller
 *   as the store's own error, as on main.
 * - **The legacy create** sends one create with a single document, no session
 *   and no token, after its uploads, outside any transaction, and a duplicate
 *   key there is the store's own error.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

type Row = Record<string, unknown>;

const T0 = new Date('2026-11-21T05:00:00.000Z');
const oid = (serial: number) =>
  new Types.ObjectId(`64631600000000000000${String(serial).padStart(4, '0')}`);

const STATE_ID = oid(1);
const SHOPPING = oid(2);
const DECOY_A = oid(10);
const DECOY_B = oid(11);
const LOGO_ROW = oid(20);
const BANNER_ROW = oid(21);
const DELETING_ROW = oid(22);

const TRACKING = 'https://track.example/money-create';
const LOGO_URL = 'https://media.example/brands/p16-money-logo.png';
const BANNER_URL = 'https://media.example/brand-banners/p16-money-banner.png';
const DELETING_URL = 'https://media.example/brands/p16-money-deleting.png';
const STORE_FAILURE = 'the run fails after the offer insert';
const AFTER_THE_LAST_WRITE = 'the commit run fails after its last write';

/** Collections the create reads or writes, with the fence's and the journal's. */
const DATA = [
  'offers',
  'categories',
  'policy_media_asset_registry',
  'policy_media_write_commands',
  'policy_media_cleanup',
] as const;

/** The offer `_id` main derives from an explicit request key. */
function ownerIdForRequestKey(requestKey: string): Types.ObjectId {
  return new Types.ObjectId(
    createHash('sha256')
      .update(`gogocash:offer-create-owner:v1:${requestKey}`)
      .digest('hex')
      .slice(0, 24),
  );
}

function registryRow(
  id: Types.ObjectId,
  url: string,
  state: 'active' | 'deleting',
  slot: string,
): Row {
  const sha = createHash('sha256').update(slot).digest('hex');
  return {
    _id: id,
    url_hash: createHash('sha256').update(url).digest('hex'),
    url,
    state,
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `offer-create:money:${slot}`,
    owner_attempt_token: `money-attempt-${slot}`,
    bucket: 'media',
    object_key: `brands/money/${slot}/${sha}.png`,
    content_sha256: sha,
    original_name: `${slot}.png`,
    content_type: 'image/png',
    createdAt: T0,
    updatedAt: T0,
  };
}

function file(name: string): Express.Multer.File {
  return {
    fieldname: name,
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: name.length,
    buffer: Buffer.from(name),
  } as unknown as Express.Multer.File;
}

/** The object the store stand-in prepares for an owner key and attempt. */
function plannedAsset(
  ownerKey: string,
  attemptToken: string,
  folder: string,
  originalName: string,
): CommandOwnedStoredMediaAsset {
  const sha = createHash('sha256').update(ownerKey).digest('hex');
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: ownerKey,
    owner_attempt_token: attemptToken,
    url: `https://media.example/${folder}/${encodeURIComponent(ownerKey)}/${originalName}`,
    bucket: 'media',
    object_key: `${folder}/${sha}.png`,
    sha256: sha,
    original_name: originalName,
    content_type: 'image/png',
  };
}

const createBody = (extra: Record<string, unknown> = {}) => ({
  brand_name: 'Money Create',
  affiliate_tracking_link: TRACKING,
  ...extra,
});

describeLocalMongo(
  'the admin offer create on a real replica set (#6463 Part 16)',
  () => {
    jest.setTimeout(120_000);
    const database = `offer_create_money_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let sideConnection: Connection;
    let m: {
      offers: Model<Offer>;
      categories: Model<Category>;
      brands: Model<Brand>;
      policies: Model<Policy>;
      sources: Model<PolicyCategorySource>;
      states: Model<PolicyIntegrityState>;
      lifecycles: Model<PolicyLifecycleCommand>;
      writeCommands: Model<PolicyMediaWriteCommand>;
      cleanups: Model<PolicyMediaCleanup>;
      registries: Model<PolicyMediaAssetRegistry>;
    };

    /**
     * What happened, in order: each storage call (`upload`, `prepare`,
     * `put`, `delete`) and each `TransactionPort.run` opening and closing,
     * named by the port (`fence`, `write`, `integrity`).
     */
    let timeline: string[];
    let media: {
      upload: jest.Mock;
      prepareCommandOwned: jest.Mock;
      putCommandOwned: jest.Mock;
      deleteCommandOwnedStrict: jest.Mock;
    };
    let categoryIntegrity: CategoryIntegrityService;
    let registry: PolicyMediaAssetRegistryService;
    let cleanup: PolicyMediaCleanupService;
    let mediaWrite: PolicyMediaWriteService;

    /** A transaction port that logs each run's opening and closing. */
    function timed(label: string): TransactionPort {
      const inner = new MongoTransactionAdapter(connection);
      return {
        run: async <T>(fn: (tx: TransactionToken) => Promise<T>) => {
          timeline.push(`${label}:open`);
          try {
            return await inner.run(fn);
          } finally {
            timeline.push(`${label}:close`);
          }
        },
      } as TransactionPort;
    }

    function makeStack(): void {
      media = {
        upload: jest.fn(async (upload: Express.Multer.File, folder: string) => {
          timeline.push('upload');
          return `https://media.example/${folder}/legacy-${upload.originalname}`;
        }),
        prepareCommandOwned: jest.fn(
          async (
            upload: Express.Multer.File,
            folder: string,
            ownerKey: string,
            attemptToken: string,
          ): Promise<PreparedCommandOwnedUpload> => {
            timeline.push('prepare');
            return {
              file: upload,
              access: 'public',
              asset: plannedAsset(
                ownerKey,
                attemptToken,
                folder,
                upload.originalname,
              ),
            } as PreparedCommandOwnedUpload;
          },
        ),
        putCommandOwned: jest.fn(
          async (prepared: PreparedCommandOwnedUpload) => {
            timeline.push('put');
            return prepared.asset;
          },
        ),
        deleteCommandOwnedStrict: jest.fn(async () => {
          timeline.push('delete');
        }),
      };
      const fenceAdapter = new MongoPolicyIntegrityFenceAdapter(
        connection,
        m.categories,
        m.offers,
        m.policies,
        m.sources,
        m.states,
        m.lifecycles,
        m.writeCommands,
        m.cleanups,
        m.registries,
      );
      const fence = new PolicyIntegrityFenceService(
        fenceAdapter,
        fenceAdapter,
        timed('fence'),
      );
      const registryAdapter = new MongoPolicyMediaAssetRegistryAdapter(
        m.registries,
        m.categories,
        m.offers,
        m.brands,
      );
      registry = new PolicyMediaAssetRegistryService(
        registryAdapter,
        registryAdapter,
      );
      const cleanupAdapter = new MongoPolicyMediaCleanupAdapter(
        m.cleanups,
        m.lifecycles,
        m.writeCommands,
      );
      cleanup = new PolicyMediaCleanupService(
        media as never,
        registry,
        fence,
        cleanupAdapter,
        cleanupAdapter,
      );
      const integrityStore = new MongoCategoryIntegrityAdapter(
        m.categories,
        m.offers,
        m.sources,
        m.states,
        m.policies,
        m.lifecycles,
      );
      categoryIntegrity = new CategoryIntegrityService(
        cleanup,
        registry,
        fence,
        integrityStore,
        integrityStore,
        timed('integrity'),
      );
      mediaWrite = new PolicyMediaWriteService(
        media as never,
        registry,
        cleanup,
        fence,
        new MongoPolicyMediaWriteAdapter(m.writeCommands),
        timed('write'),
      );
    }

    /**
     * OfferService as Nest builds it, on the models of this database: by
     * position, then the property-injected fields. The only lines the move
     * changes.
     */
    function makeService(): OfferService {
      const positional: unknown[] = Array.from({ length: 23 }, () => ({}));
      positional[0] = m.offers;
      positional[4] = m.categories;
      positional[16] = media;
      positional[17] = categoryIntegrity;
      positional[18] = mediaWrite;
      positional[19] = registry;
      positional[20] = cleanup;
      const service = new (
        OfferService as unknown as new (...args: unknown[]) => OfferService
      )(...positional);
      Object.assign(service, {
        offerCreate: new MongoOfferCreateAdapter(m.offers),
      });
      return service;
    }

    const side = (name: string) => sideConnection.collection(name);
    const rowsOf = (name: string) =>
      side(name).find({}).sort({ _id: 1 }).toArray();
    const epoch = async () =>
      (await side('policy_integrity_states').findOne({ _id: STATE_ID }))
        ?.write_epoch;
    const revisionOf = async (id: Types.ObjectId) =>
      (await side('policy_media_asset_registry').findOne({ _id: id }))
        ?.revision;

    /** Every row the create may touch, and the integrity epoch. */
    async function snapshot() {
      const rows: Record<string, unknown> = {};
      for (const name of DATA) rows[name] = await rowsOf(name);
      rows.epoch = await epoch();
      return rows;
    }

    async function seed({ latch = true }: { latch?: boolean } = {}) {
      for (const name of [...DATA, 'policy_integrity_states']) {
        await side(name).deleteMany({});
      }
      if (latch) {
        await side('policy_integrity_states').insertOne({
          _id: STATE_ID,
          key: 'category-integrity',
          status: 'ready',
          migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
          write_epoch: 0,
          createdAt: T0,
          updatedAt: T0,
        });
      }
      await side('categories').insertOne({
        _id: SHOPPING,
        name: 'Shopping',
        name_normalized: 'shopping',
        lifecycle_status: 'active',
        revision: 1,
        sort_order: 1,
        createdAt: T0,
        updatedAt: T0,
      });
      await side('offers').insertMany([
        { _id: DECOY_A, offer_name: 'Decoy A', source: 'manual', offer_id: 1 },
        { _id: DECOY_B, offer_name: 'Decoy B', source: 'involve', offer_id: 2 },
      ]);
      await side('policy_media_asset_registry').insertMany([
        registryRow(LOGO_ROW, LOGO_URL, 'active', 'logo'),
        registryRow(BANNER_ROW, BANNER_URL, 'active', 'banner'),
        registryRow(DELETING_ROW, DELETING_URL, 'deleting', 'deleting'),
      ]);
    }

    /** The next offer create inserts its document, then the run fails. */
    function failAfterTheOfferInsert(
      failure: Error = new Error(STORE_FAILURE),
    ) {
      const create = m.offers.create.bind(m.offers) as (
        ...args: unknown[]
      ) => Promise<unknown>;
      return jest.spyOn(m.offers, 'create').mockImplementationOnce((async (
        ...args: unknown[]
      ) => {
        await create(...args);
        throw failure;
      }) as never);
    }

    /** What the commit run saw through its own session when it failed. */
    type InsideTheRun = {
      marked?: boolean;
      offer?: Row | null;
      command?: Row | null;
      category?: unknown;
      revisions: Record<string, unknown>;
      epoch?: unknown;
      committedEpoch?: unknown;
    };

    /**
     * The next `markCommitted` makes its real write, the last write of the
     * media write's commit run, and then the run fails. `inside` holds what
     * the run saw at that moment through its own session (the offer, the
     * command, the category, each URL's registry revision and the epoch, all
     * written and none committed), and `committedEpoch` the epoch committed
     * outside the run, read on the side connection.
     */
    function failAfterTheCommittedMark(
      owner: Types.ObjectId,
      urls: string[],
      failure: Error,
    ) {
      const inside: InsideTheRun = { revisions: {} };
      const proto = MongoPolicyMediaWriteAdapter.prototype as unknown as {
        markCommitted: (...args: unknown[]) => Promise<boolean>;
      };
      const markCommitted = proto.markCommitted;
      const spy = jest
        .spyOn(proto, 'markCommitted')
        .mockImplementationOnce(async function (
          this: unknown,
          ...args: unknown[]
        ) {
          inside.marked = await markCommitted.apply(this, args);
          const session = mongoSessionOf(args[4] as TransactionToken);
          const own = (name: string) => connection.db!.collection(name);
          inside.offer = await own('offers').findOne(
            { _id: owner },
            { session },
          );
          inside.command = await own('policy_media_write_commands').findOne(
            { request_key: String(args[0]) },
            { session },
          );
          inside.category = (
            await own('categories').findOne({ _id: SHOPPING }, { session })
          )?.revision;
          for (const url of urls) {
            inside.revisions[url] = (
              await own('policy_media_asset_registry').findOne(
                { url },
                { session },
              )
            )?.revision;
          }
          inside.epoch = (
            await own('policy_integrity_states').findOne(
              { _id: STATE_ID },
              { session },
            )
          )?.write_epoch;
          inside.committedEpoch = await epoch();
          throw failure;
        });
      return { spy, inside };
    }

    /**
     * The epoch, and the registry row of `url` when given, as they are
     * committed when the failed command's compensation starts: after the
     * failure's claim (the one fenced run between the failure and the
     * compensation) and before the cleanup claims anything.
     */
    function whenTheCompensationStarts(url?: string) {
      const seen: { epoch?: unknown; registry?: Row | null } = {};
      const compensate = cleanup.compensateMediaWriteCommand.bind(cleanup);
      jest
        .spyOn(cleanup, 'compensateMediaWriteCommand')
        .mockImplementation(async (...args) => {
          seen.epoch = await epoch();
          if (url) {
            seen.registry = await side('policy_media_asset_registry').findOne({
              url,
            });
          }
          return compensate(...args);
        });
      return seen;
    }

    /** Whether a storage call ran while any transaction was open. */
    function storageCallsInsideARun(): string[] {
      let open = 0;
      const inside: string[] = [];
      for (const event of timeline) {
        if (event.endsWith(':open')) open += 1;
        else if (event.endsWith(':close')) open -= 1;
        else if (open > 0) inside.push(event);
      }
      return inside;
    }

    beforeAll(async () => {
      const open = () =>
        mongoose
          .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
            autoIndex: false,
            autoCreate: false,
            monitorCommands: true,
            serverSelectionTimeoutMS: 10_000,
          })
          .asPromise();
      connection = await open();
      sideConnection = await open();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (!hello.setName) {
        throw new Error(
          'The admin offer create money suite needs a loopback replica set; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27018/?replicaSet=rs0',
        );
      }
      const model = <T>(name: string, schema: unknown) =>
        connection.model(name, schema as never) as unknown as Model<T>;
      m = {
        offers: model(Offer.name, OfferSchema),
        categories: model(Category.name, CategorySchema),
        brands: model(Brand.name, BrandSchema),
        policies: model(Policy.name, PolicySchema),
        sources: model(PolicyCategorySource.name, PolicyCategorySourceSchema),
        states: model(PolicyIntegrityState.name, PolicyIntegrityStateSchema),
        lifecycles: model(
          PolicyLifecycleCommand.name,
          PolicyLifecycleCommandSchema,
        ),
        writeCommands: model(
          PolicyMediaWriteCommand.name,
          PolicyMediaWriteCommandSchema,
        ),
        cleanups: model(PolicyMediaCleanup.name, PolicyMediaCleanupSchema),
        registries: model(
          PolicyMediaAssetRegistry.name,
          PolicyMediaAssetRegistrySchema,
        ),
      };
      // Every collection exists, with its indexes, before the first run
      // reads or writes it (the fence checks the integrity indexes).
      for (const each of Object.values(m) as Model<unknown>[]) {
        await each.createCollection();
        await each.createIndexes();
      }
    });

    beforeEach(async () => {
      timeline = [];
      await seed();
      makeStack();
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      await sideConnection?.close();
    });

    describe('the no-upload run (no file, no request key)', () => {
      it('commits the offer, the category touch, each payload URL touch and the epoch in one transaction', async () => {
        const log = transactionCommandLog(() => connection);
        const service = makeService();
        await log.begin();
        const created = (await service.createAdminOffer(
          createBody({ logo: LOGO_URL, banner: BANNER_URL }),
        )) as unknown as Row;
        const commands = (await log.end()) as LoggedCommand[];

        const stored = await side('offers').findOne({ _id: created._id });
        expect(stored).toMatchObject({
          offer_name: 'Money Create - CPS',
          source: 'manual',
          logo: LOGO_URL,
          banner: BANNER_URL,
          categories_normalized: 'shopping',
        });
        expect(await side('offers').countDocuments({})).toBe(3);
        // Each distinct payload URL is touched once: four logo fields hold
        // one URL, two banner fields another.
        expect(await revisionOf(LOGO_ROW)).toBe(2);
        expect(await revisionOf(BANNER_ROW)).toBe(2);
        expect(await revisionOf(DELETING_ROW)).toBe(1);
        expect(
          (await side('categories').findOne({ _id: SHOPPING }))?.revision,
        ).toBe(2);
        expect(await epoch()).toBe(1);

        const writes = commands.filter(
          (row) =>
            'collection' in row &&
            (row.op === 'findAndModify' || row.op === 'insert'),
        ) as Array<Extract<LoggedCommand, { collection: string }>>;
        expect(
          writes.map((row) => [row.op, row.collection, row.transaction]),
        ).toEqual([
          ['findAndModify', 'policy_integrity_states', 'starts'],
          ['findAndModify', 'categories', 'in'],
          ['findAndModify', 'policy_media_asset_registry', 'in'],
          ['findAndModify', 'policy_media_asset_registry', 'in'],
          ['insert', 'offers', 'in'],
        ]);
        expect(
          commands.filter((row) => row.op === 'commitTransaction'),
        ).toHaveLength(1);
        expect(storageCallsInsideARun()).toEqual([]);
        expect(timeline).toEqual(['fence:open', 'fence:close']);
      });

      it('commits nothing when the run fails after the offer insert', async () => {
        const before = await snapshot();
        const spy = failAfterTheOfferInsert();
        const service = makeService();

        await expect(
          service.createAdminOffer(
            createBody({ logo: LOGO_URL, banner: BANNER_URL }),
          ),
        ).rejects.toThrow(STORE_FAILURE);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(await snapshot()).toEqual(before);
        expect(before.epoch).toBe(0);
        expect(await revisionOf(LOGO_ROW)).toBe(1);
      });

      it('commits nothing when a payload URL touch is refused after another touch', async () => {
        const before = await snapshot();
        const service = makeService();

        const failure = await service
          .createAdminOffer(
            createBody({ logo: LOGO_URL, banner: DELETING_URL }),
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(ConflictException);
        expect((failure as Error).message).toBe(
          'The policy media URL cannot be attached while it is deleting.',
        );
        // The logo was touched in the run before the banner was refused.
        expect(await snapshot()).toEqual(before);
      });

      it('runs again after a transient failure after the offer insert, and commits once', async () => {
        const transient = new mongoose.mongo.MongoServerError({
          message: 'a write conflict after the offer insert',
          code: 112,
          errorLabels: ['TransientTransactionError'],
        });
        const spy = failAfterTheOfferInsert(transient);
        const service = makeService();

        const created = (await service.createAdminOffer(
          createBody({ logo: LOGO_URL }),
        )) as unknown as Row;

        expect(spy).toHaveBeenCalledTimes(2);
        expect(await side('offers').countDocuments({})).toBe(3);
        expect(
          await side('offers').findOne({ _id: created._id }),
        ).toMatchObject({ offer_name: 'Money Create - CPS', logo: LOGO_URL });
        // The first attempt's touches and epoch were undone: each once.
        expect(await revisionOf(LOGO_ROW)).toBe(2);
        expect(
          (await side('categories').findOne({ _id: SHOPPING }))?.revision,
        ).toBe(2);
        expect(await epoch()).toBe(1);
      });

      it("a duplicate key on the offer insert reaches the caller as the store's own error, and commits nothing", async () => {
        // The owner id is minted: pin the generator and the clock so it is
        // known, and store an offer under it first.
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
        const generator = Types.ObjectId as unknown as {
          PROCESS_UNIQUE: Uint8Array;
          index: number;
        };
        generator.PROCESS_UNIQUE = new Uint8Array([6, 4, 6, 3, 16]);
        generator.index = 7;
        const minted = new Types.ObjectId();
        generator.index = 7;
        await side('offers').insertOne({
          _id: minted,
          offer_name: 'Already here',
          source: 'involve',
          offer_id: 3,
        });
        const before = await snapshot();
        const service = makeService();

        const failure = await service
          .createAdminOffer(createBody({ logo: LOGO_URL }))
          .catch((error: unknown) => error);

        expect(failure).not.toBeInstanceOf(DuplicateKeyError);
        expect(failure).toBeInstanceOf(mongoose.mongo.MongoServerError);
        expect(isMongoDuplicateKey(failure)).toBe(true);
        expect(String((failure as Error).message)).toContain(
          minted.toHexString(),
        );
        expect(await snapshot()).toEqual(before);
      });
    });

    describe('the durable media write (an upload or a request key)', () => {
      const KEY = 'offer-p16-money-key-01';
      const OWNER = ownerIdForRequestKey(KEY);
      const uploadedLogo = () =>
        plannedAsset(`${KEY}:logo`, 'any', 'brands', 'money-logo.png').url;

      it('commits once with the upload: the offer, the committed command, and the uploaded URL touched twice', async () => {
        const log = transactionCommandLog(() => connection);
        const service = makeService();
        await log.begin();
        const created = (await service.createAdminOffer(
          createBody({ request_key: KEY }),
          { logo_desktop: [file('money-logo.png')] },
        )) as unknown as Row;
        const commands = (await log.end()) as LoggedCommand[];

        expect(String(created._id)).toBe(OWNER.toHexString());
        const stored = await side('offers').findOne({ _id: OWNER });
        expect(stored).toMatchObject({
          logo: uploadedLogo(),
          logo_desktop: uploadedLogo(),
          logo_asset: expect.objectContaining({
            url: uploadedLogo(),
            owner_key: `${KEY}:logo`,
          }),
        });
        const command = await side('policy_media_write_commands').findOne({
          request_key: KEY,
        });
        expect(command).toMatchObject({
          status: 'committed',
          owner_type: 'offer',
          operation: 'offer-create',
        });
        // Registered at revision 1 before the Put; the commit run touches it,
        // and `persist` touches every payload URL again: revision 3 (#6799).
        const uploaded = await side('policy_media_asset_registry').findOne({
          url: uploadedLogo(),
        });
        expect(uploaded).toMatchObject({ state: 'active', revision: 3 });
        expect(media.putCommandOwned).toHaveBeenCalledTimes(1);
        expect(storageCallsInsideARun()).toEqual([]);

        // The offer insert is in the commit's transaction, with the touches.
        const insert = commands.find(
          (row) =>
            row.op === 'insert' &&
            'collection' in row &&
            row.collection === 'offers',
        );
        expect(insert).toMatchObject({ transaction: 'in' });
      });

      it('commits nothing when the run fails after the offer insert in its commit: the command is compensated and the object deleted', async () => {
        const spy = failAfterTheOfferInsert();
        // The registry row as the compensation finds it: the cleanup's own
        // claim and delete then move its revision and state.
        let atCompensation: Row | null = null;
        const compensate = cleanup.compensateMediaWriteCommand.bind(cleanup);
        jest
          .spyOn(cleanup, 'compensateMediaWriteCommand')
          .mockImplementation(async (...args) => {
            atCompensation = await side('policy_media_asset_registry').findOne({
              url: uploadedLogo(),
            });
            return compensate(...args);
          });
        const service = makeService();

        await expect(
          service.createAdminOffer(createBody({ request_key: KEY }), {
            logo_desktop: [file('money-logo.png')],
          }),
        ).rejects.toThrow(STORE_FAILURE);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(await side('offers').findOne({ _id: OWNER })).toBeNull();
        expect(await side('offers').countDocuments({})).toBe(2);
        // No touch of the commit run commits: the object was registered at
        // revision 1 before the Put, and is still at 1 when the compensation
        // starts; the cleanup then deletes it.
        expect(atCompensation).toMatchObject({ revision: 1, state: 'active' });
        const uploaded = await side('policy_media_asset_registry').findOne({
          url: uploadedLogo(),
        });
        expect(uploaded).toMatchObject({ state: 'deleted' });
        expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(1);
        const command = await side('policy_media_write_commands').findOne({
          request_key: KEY,
        });
        expect(command).toMatchObject({
          status: 'failed',
          last_error: STORE_FAILURE,
        });
        expect(await revisionOf(LOGO_ROW)).toBe(1);
        expect(await epoch()).toBeGreaterThan(0);

        // The same request again is refused while its failed command stays
        // (409 IN_FLIGHT), as on main: nothing more is stored or uploaded.
        const retry = await makeService()
          .createAdminOffer(createBody({ request_key: KEY }), {
            logo_desktop: [file('money-logo.png')],
          })
          .catch((error: unknown) => error);
        expect(retry).toBeInstanceOf(ConflictException);
        expect((retry as ConflictException).getResponse()).toMatchObject({
          code: 'IN_FLIGHT',
        });
        expect(await side('offers').findOne({ _id: OWNER })).toBeNull();
        expect(media.putCommandOwned).toHaveBeenCalledTimes(1);
      });

      it("commits nothing when the commit run fails after its last write, with a request key and no upload: no offer, no touch, the run's epoch undone, the command failed", async () => {
        const key = 'offer-p16-money-key-02';
        const owner = ownerIdForRequestKey(key);
        const failure = new Error(AFTER_THE_LAST_WRITE);
        const { spy, inside } = failAfterTheCommittedMark(
          owner,
          [LOGO_URL, BANNER_URL],
          failure,
        );
        const atCompensation = whenTheCompensationStarts();
        const service = makeService();

        const thrown = await service
          .createAdminOffer(
            createBody({
              request_key: key,
              logo: LOGO_URL,
              banner: BANNER_URL,
            }),
          )
          .catch((error: unknown) => error);

        expect(thrown).toBe(failure);
        expect(spy).toHaveBeenCalledTimes(1);
        // None of the run's writes is stored: no offer, and the category
        // and each payload URL at their old revisions.
        expect(await side('offers').findOne({ _id: owner })).toBeNull();
        expect(await side('offers').countDocuments({})).toBe(2);
        expect(
          (await side('categories').findOne({ _id: SHOPPING }))?.revision,
        ).toBe(1);
        expect(await revisionOf(LOGO_ROW)).toBe(1);
        expect(await revisionOf(BANNER_ROW)).toBe(1);
        expect(
          await side('policy_media_write_commands').findOne({
            request_key: key,
          }),
        ).toMatchObject({ status: 'failed', last_error: AFTER_THE_LAST_WRITE });
        // The run's epoch: two fenced runs commit before it (the journal and
        // the committing mark), so the run writes epoch 3, seen only inside
        // it. The run is rolled back, so the failure's claim, the one fenced
        // run before the compensation, commits 3 again.
        expect(inside.committedEpoch).toBe(2);
        expect(inside.epoch).toBe(3);
        expect(atCompensation.epoch).toBe(3);
        // Inside the run, at the failure, every one of those writes had been
        // made: the failure comes after the run's last write.
        expect(inside).toMatchObject({
          marked: true,
          offer: { logo: LOGO_URL, banner: BANNER_URL },
          command: { status: 'committed' },
          category: 2,
          revisions: { [LOGO_URL]: 2, [BANNER_URL]: 2 },
        });
        // No upload: nothing was put, so nothing is deleted.
        expect(media.putCommandOwned).not.toHaveBeenCalled();
        expect(media.deleteCommandOwnedStrict).not.toHaveBeenCalled();
      });

      it("commits nothing when the commit run fails after its last write, with an upload: no offer, no touch, the run's epoch undone, the command failed and the upload compensated", async () => {
        const key = 'offer-p16-money-key-03';
        const owner = ownerIdForRequestKey(key);
        const uploaded = plannedAsset(
          `${key}:logo`,
          'any',
          'brands',
          'money-logo.png',
        ).url;
        const failure = new Error(AFTER_THE_LAST_WRITE);
        const { spy, inside } = failAfterTheCommittedMark(
          owner,
          [uploaded, BANNER_URL],
          failure,
        );
        const atCompensation = whenTheCompensationStarts(uploaded);
        const service = makeService();

        const thrown = await service
          .createAdminOffer(
            createBody({ request_key: key, banner: BANNER_URL }),
            {
              logo_desktop: [file('money-logo.png')],
            },
          )
          .catch((error: unknown) => error);

        expect(thrown).toBe(failure);
        expect(spy).toHaveBeenCalledTimes(1);
        // None of the run's writes is stored: no offer, the category and the
        // banner URL at their old revisions, and the planned asset at the
        // revision it was registered with before the Put (1) when the
        // compensation starts.
        expect(await side('offers').findOne({ _id: owner })).toBeNull();
        expect(await side('offers').countDocuments({})).toBe(2);
        expect(
          (await side('categories').findOne({ _id: SHOPPING }))?.revision,
        ).toBe(1);
        expect(await revisionOf(BANNER_ROW)).toBe(1);
        expect(atCompensation.registry).toMatchObject({
          revision: 1,
          state: 'active',
        });
        expect(
          await side('policy_media_write_commands').findOne({
            request_key: key,
          }),
        ).toMatchObject({ status: 'failed', last_error: AFTER_THE_LAST_WRITE });
        // The run's epoch: three fenced runs commit before it (the journal,
        // the upload's confirm and the committing mark), so the run writes
        // epoch 4, seen only inside it, and the failure's claim commits 4.
        expect(inside.committedEpoch).toBe(3);
        expect(inside.epoch).toBe(4);
        expect(atCompensation.epoch).toBe(4);
        // The upload is compensated: its object deleted, its row deleted.
        expect(media.putCommandOwned).toHaveBeenCalledTimes(1);
        expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(1);
        expect(
          await side('policy_media_asset_registry').findOne({ url: uploaded }),
        ).toMatchObject({ state: 'deleted' });
        // Inside the run, at the failure: the offer with the uploaded logo,
        // the committed mark, the category, the planned asset touched twice
        // (the commit's touch and `persist`'s, #6799) and the banner once.
        expect(inside).toMatchObject({
          marked: true,
          offer: { logo: uploaded, banner: BANNER_URL },
          command: { status: 'committed' },
          category: 2,
          revisions: { [uploaded]: 3, [BANNER_URL]: 2 },
        });
      });

      it('runs the commit again after a transient failure after the offer insert, and commits once', async () => {
        const transient = new mongoose.mongo.MongoServerError({
          message: 'a write conflict after the offer insert',
          code: 112,
          errorLabels: ['TransientTransactionError'],
        });
        const spy = failAfterTheOfferInsert(transient);
        const service = makeService();

        const created = (await service.createAdminOffer(
          createBody({ request_key: KEY }),
          { logo_desktop: [file('money-logo.png')] },
        )) as unknown as Row;

        expect(spy).toHaveBeenCalledTimes(2);
        expect(String(created._id)).toBe(OWNER.toHexString());
        expect(await side('offers').countDocuments({ _id: OWNER })).toBe(1);
        expect(await side('offers').countDocuments({})).toBe(3);
        const uploaded = await side('policy_media_asset_registry').findOne({
          url: uploadedLogo(),
        });
        expect(uploaded).toMatchObject({ state: 'active', revision: 3 });
        expect(
          await side('policy_media_write_commands').findOne({
            request_key: KEY,
          }),
        ).toMatchObject({ status: 'committed' });
        expect(media.putCommandOwned).toHaveBeenCalledTimes(1);
      });

      it('stores nothing while a transaction is open: every Put comes before the commit run', async () => {
        const service = makeService();

        await service.createAdminOffer(createBody(), {
          logo_desktop: [file('money-logo.png')],
          banner: [file('money-banner.png')],
        });

        expect(storageCallsInsideARun()).toEqual([]);
        expect(media.putCommandOwned).toHaveBeenCalledTimes(2);
        // The write's runs: the journal, then the commit. The fence's runs:
        // a confirm per object, then the committing mark.
        const writeRuns = timeline
          .map((event, index) => [event, index] as const)
          .filter(([event]) => event === 'write:open')
          .map(([, index]) => index);
        expect(writeRuns).toHaveLength(2);
        const puts = timeline
          .map((event, index) => [event, index] as const)
          .filter(([event]) => event === 'put')
          .map(([, index]) => index);
        expect(Math.max(...puts)).toBeLessThan(writeRuns[1]);
        expect(Math.min(...puts)).toBeGreaterThan(writeRuns[0]);
        expect(timeline).toEqual([
          'prepare',
          'prepare',
          'write:open',
          'write:close',
          'put',
          'fence:open',
          'fence:close',
          'put',
          'fence:open',
          'fence:close',
          'fence:open',
          'fence:close',
          'write:open',
          'write:close',
        ]);
        // The generated request key names the minted owner.
        const [command] = await rowsOf('policy_media_write_commands');
        expect(String(command.request_key)).toMatch(
          new RegExp(
            `^offer-create:${String(command.owner_id)}:[0-9a-f-]{36}$`,
          ),
        );
        const stored = await side('offers').findOne({ _id: command.owner_id });
        expect(stored).toMatchObject({
          logo_asset: expect.objectContaining({
            owner_key: `${String(command.request_key)}:logo`,
          }),
          banner_asset: expect.objectContaining({
            owner_key: `${String(command.request_key)}:banner`,
          }),
        });
      });

      it('refuses a policy category that is not an id with 400, before any upload, journal or write', async () => {
        const before = await snapshot();
        const service = makeService();

        const failure = await service
          .createAdminOffer(
            createBody({
              request_key: KEY,
              policy_category_id: 'not-an-object-id',
            }),
            { logo_desktop: [file('money-logo.png')] },
          )
          .catch((error: unknown) => error);

        expect(failure).toMatchObject({
          status: 400,
          message: 'policy_category_id is invalid',
        });
        expect(timeline).toEqual([]);
        expect(await snapshot()).toEqual(before);
      });

      it('replays a committed request key from the owner read on the primary, with no new write and no upload', async () => {
        const service = makeService();
        const committed = (await service.createAdminOffer(
          createBody({ request_key: KEY }),
          { logo_desktop: [file('money-logo.png')] },
        )) as unknown as Row;
        const after = await snapshot();
        timeline = [];

        const replayed = (await makeService().createAdminOffer(
          createBody({ request_key: KEY }),
          { logo_desktop: [file('money-logo.png')] },
        )) as unknown as Row;

        expect(String(replayed._id)).toBe(String(committed._id));
        expect(JSON.parse(JSON.stringify(replayed))).toEqual(
          JSON.parse(
            JSON.stringify(await side('offers').findOne({ _id: OWNER })),
          ),
        );
        expect(await snapshot()).toEqual(after);
        expect(timeline).toEqual([]);
        expect(media.putCommandOwned).toHaveBeenCalledTimes(1);
      });

      it("a duplicate key on the offer insert reaches the caller as the store's own error; the command records the port's duplicate and the object is deleted", async () => {
        await side('offers').insertOne({
          _id: OWNER,
          offer_name: 'Already here',
          source: 'involve',
          offer_id: 4,
        });
        const service = makeService();

        const failure = await service
          .createAdminOffer(createBody({ request_key: KEY }), {
            logo_desktop: [file('money-logo.png')],
          })
          .catch((error: unknown) => error);

        expect(failure).not.toBeInstanceOf(DuplicateKeyError);
        expect(failure).toBeInstanceOf(mongoose.mongo.MongoServerError);
        expect(isMongoDuplicateKey(failure)).toBe(true);
        expect(await side('offers').countDocuments({ _id: OWNER })).toBe(1);
        expect((await side('offers').findOne({ _id: OWNER }))?.offer_name).toBe(
          'Already here',
        );
        expect(media.deleteCommandOwnedStrict).toHaveBeenCalledTimes(1);
        // The one difference from main (#6799): `executeWithTx` hands the
        // failure resolution the transaction port's `DuplicateKeyError`, so
        // the failed command's `last_error` is its message. On main it was
        // the store's text ("E11000 duplicate key error ...").
        expect(
          await side('policy_media_write_commands').findOne({
            request_key: KEY,
          }),
        ).toMatchObject({
          status: 'failed',
          last_error: new DuplicateKeyError().message,
        });
      });
    });

    describe('logging', () => {
      it('logs nothing on any path: a create of each kind, a replay, a refused touch, a failed run and a duplicate', async () => {
        const capture = captureEveryLog();
        try {
          const service = makeService();
          await service.createAdminOffer(createBody({ logo: LOGO_URL }));
          await service.createAdminOffer(
            createBody({ request_key: 'offer-p16-money-log-01' }),
            { logo_desktop: [file('money-logo.png')] },
          );
          await service.createAdminOffer(
            createBody({ request_key: 'offer-p16-money-log-01' }),
            { logo_desktop: [file('money-logo.png')] },
          );
          await service
            .createAdminOffer(createBody({ logo: DELETING_URL }))
            .catch(() => undefined);
          failAfterTheOfferInsert();
          await service
            .createAdminOffer(
              createBody({ request_key: 'offer-p16-money-log-02' }),
              { logo_desktop: [file('money-logo.png')] },
            )
            .catch(() => undefined);
          await side('offers').insertOne({
            _id: ownerIdForRequestKey('offer-p16-money-log-03'),
            offer_name: 'Already here',
            source: 'involve',
            offer_id: 5,
          });
          await service
            .createAdminOffer(
              createBody({ request_key: 'offer-p16-money-log-03' }),
            )
            .catch(() => undefined);
          expect(capture.calls).toEqual([]);
        } finally {
          capture.restore();
        }
      });
    });

    describe('the legacy create (before the latch)', () => {
      beforeEach(async () => {
        await seed({ latch: false });
      });

      it('sends one create with a single document, no session and no token, after the uploads, outside any transaction', async () => {
        const create = jest.spyOn(m.offers, 'create');
        const log = transactionCommandLog(() => connection);
        const service = makeService();
        await log.begin();
        const created = (await service.createAdminOffer(createBody(), {
          logo_desktop: [file('legacy-logo.png')],
          banner: [file('legacy-banner.png')],
        })) as unknown as Row;
        const commands = (await log.end()) as LoggedCommand[];

        expect(create).toHaveBeenCalledTimes(1);
        expect(create.mock.calls[0]).toHaveLength(1);
        expect(Array.isArray(create.mock.calls[0][0])).toBe(false);
        expect(timeline).toEqual(['upload', 'upload']);
        const inserts = commands.filter(
          (row) =>
            row.op === 'insert' &&
            'collection' in row &&
            row.collection === 'offers',
        );
        expect(inserts).toEqual([
          expect.objectContaining({ transaction: 'none' }),
        ]);
        expect(
          commands.some(
            (row) =>
              row.op === 'commitTransaction' || row.op === 'abortTransaction',
          ),
        ).toBe(false);
        expect(
          await side('offers').findOne({ _id: created._id }),
        ).toMatchObject({
          logo: 'https://media.example/brands/legacy-legacy-logo.png',
          banner:
            'https://media.example/brand-banners/legacy-legacy-banner.png',
        });
        expect(await epoch()).toBeUndefined();
      });

      it("a duplicate key reaches the caller as the store's own error", async () => {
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
        // The legacy offer id is the clock's milliseconds.
        await side('offers').insertOne({
          _id: oid(30),
          offer_name: 'Same millisecond',
          source: 'manual',
          offer_id: T0.getTime(),
        });
        const before = await rowsOf('offers');
        const service = makeService();

        const failure = await service
          .createAdminOffer(createBody())
          .catch((error: unknown) => error);

        expect(failure).not.toBeInstanceOf(DuplicateKeyError);
        expect(failure).toBeInstanceOf(mongoose.mongo.MongoServerError);
        expect(isMongoDuplicateKey(failure)).toBe(true);
        expect(await rowsOf('offers')).toEqual(before);
      });
    });
  },
);
