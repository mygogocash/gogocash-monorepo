import path from 'node:path';
import { inspect } from 'node:util';

import { HttpException } from '@nestjs/common';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { MEDIA_FOLDER, type MediaFolder } from 'src/media/media-folders.config';
import type {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
} from 'src/media/stored-media.service';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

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
 * #6462 Part 7. What `PolicyMediaWriteService.execute` returns, logs and
 * writes in the branches of its upload confirm, its committing mark and its
 * commit that the 43 steps of `policy-media-write.recorded.mongo.spec.ts`
 * do not take, recorded on the service before those calls move behind
 * `PolicyMediaWritePort` and `TransactionPort.run`:
 *   - the confirm matching nothing (the command taken during the Put), and
 *     its write refused;
 *   - the committing mark matching nothing (an object no longer confirmed),
 *     and its write refused;
 *   - the commit's owned read finding nothing, the registry touch refused,
 *     the registry's own 409 at the touch, a raw E11000 from the owner
 *     write, the commit's claim matching nothing, and its write refused;
 *   - a write conflict on the command during the commit: the store runs the
 *     commit again, and the owner write with it.
 * Its files sit in their own folder, `recorded/policy-media-write/commit/`,
 * because the first spec's orphan check reads its folder alone.
 *
 * The harness is the first spec's. Each command keeps its session: `no
 * transaction`, `starts a transaction` or `in the transaction`, and the
 * commit or abort that ends it. `lsid`, `txnNumber` and `$db` are dropped,
 * and an insert drops its `_id`. Attempt, compensation and delete tokens are
 * random, so they read `<random uuid>`. A server-made id reads
 * `generated-<n>`, numbered within each step. This run's random database
 * name reads `<database>` wherever a stored error message names it. A step's
 * own interleaved write, and every validator it sets, goes through a second
 * client, so it stays out of the command log; a write the owner commit makes
 * with the session it was given is the caller's own, so it is logged. Row
 * effects sort each row's keys: the server orders an upserted row's fields
 * as it likes.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const WRITE_COMMANDS = 'policy_media_write_commands';
const STATES = 'policy_integrity_states';
const REGISTRY = 'policy_media_asset_registry';
const CLEANUPS = 'policy_media_cleanup';
const LOGGED_COLLECTIONS = new Set([
  WRITE_COMMANDS,
  STATES,
  REGISTRY,
  CLEANUPS,
  'policy_lifecycle_commands',
  'categories',
  'offers',
  'brands',
]);

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462600000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const OFFER_ID = oid(3);
const FIXED_IDS = new Set<string>();

function fixed(serial: number): Types.ObjectId {
  const id = oid(serial);
  FIXED_IDS.add(id.toHexString());
  return id;
}
[STATE_ID, OFFER_ID].forEach((id) => FIXED_IDS.add(id.toHexString()));

const REQUEST_KEY = `offer-update:${OFFER_ID.toHexString()}:media-r1`;
const PAYLOAD_HASH = '5'.repeat(64);
const SHA_BY_ROLE: Record<string, string> = {
  logo: 'a'.repeat(64),
  banner: 'b'.repeat(64),
};

type RecordedOwner = { owner_id: string; title: string };
const OWNER: RecordedOwner = {
  owner_id: OFFER_ID.toHexString(),
  title: 'Recorded offer',
};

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

/** The object the media stand-in prepares: its URL and key never change. */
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

function urlOf(role: 'logo' | 'banner'): string {
  const upload = role === 'logo' ? LOGO_UPLOAD : BANNER_UPLOAD;
  return plannedAsset(
    `${REQUEST_KEY}:${role}`,
    'any',
    upload.folder,
    upload.file.originalname,
  ).url;
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** This run's database: a stored store error message names it. */
const DATABASE = `recorded_policy_media_write_commit_${process.pid}_${Date.now()}`;

/** A random token reads `<random uuid>`, and this run's database `<database>`. */
function redactUuids(value: unknown): unknown {
  if (typeof value === 'string') {
    if (UUID.test(value)) return '<random uuid>';
    return value.split(DATABASE).join('<database>');
  }
  if (Array.isArray(value)) return value.map(redactUuids);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = redactUuids(inner);
    }
    return out;
  }
  return value;
}

function redacted(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => redactUuids(await source.end()),
  };
}

/** Labels for server-made ids, numbered from 1 in each step. */
const generatedLabels = new Map<string, string>();

function labelFor(hex: string): string {
  let label = generatedLabels.get(hex);
  if (!label) {
    label = `generated-${generatedLabels.size + 1}`;
    generatedLabels.set(hex, label);
  }
  return label;
}

/** A server-made ObjectId reads `generated-<n>`; a seeded one keeps its hex. */
function labelled(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    const hex = value.toHexString();
    return FIXED_IDS.has(hex) ? value : labelFor(hex);
  }
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(labelled);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = labelled(inner);
    }
    return out;
  }
  return value;
}

/** The same labels for the `{ $oid }` ids of a command log or a row effect. */
function labelledIds(source: EffectSource): EffectSource {
  const relabel = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(relabel);
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && typeof record.$oid === 'string') {
      const hex = record.$oid;
      return FIXED_IDS.has(hex) ? record : { $oid: labelFor(hex) };
    }
    return Object.fromEntries(keys.map((key) => [key, relabel(record[key])]));
  };
  return {
    begin: () => source.begin(),
    end: async () => relabel(await source.end()),
  };
}

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'number') {
    // A store error: its message can name this run's random database.
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      code,
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

async function settled(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { ok: true, value: labelled(await run()) };
  } catch (error) {
    return thrown(error);
  }
}

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          sortedKeys((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

/**
 * Each row's keys sorted, and rows whose `_id` is left out sorted by their
 * content: the server orders an upserted row's fields as it likes (#6462
 * Part 5, first pass L-2).
 */
function stableChanges(source: EffectSource): EffectSource {
  const rank: Record<string, number> = { inserted: 0, updated: 1, deleted: 2 };
  return {
    begin: () => source.begin(),
    end: async () => {
      const changes = (await source.end()) as Array<{
        op: string;
        row: Record<string, unknown>;
      }>;
      return changes
        .map((change) => ({ op: change.op, row: sortedKeys(change.row) }))
        .sort((a, b) => {
          const byOp = (rank[a.op] ?? 9) - (rank[b.op] ?? 9);
          if (byOp !== 0) return byOp;
          const left = JSON.stringify(a.row);
          const right = JSON.stringify(b.row);
          return left === right ? 0 : left < right ? -1 : 1;
        });
    },
  };
}

/**
 * The command as the driver puts it on the wire. The monitoring event holds
 * the objects Mongoose built, such as a cast subdocument; BSON keeps what is
 * sent, and an `undefined` value becomes `null` as the driver serializes it.
 */
function onTheWire(command: Record<string, unknown>): Record<string, unknown> {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize(command, { ignoreUndefined: false }));
}

function sessionOf(command: Record<string, unknown>): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/**
 * The step's commands on the logged collections, each with its session, plus
 * the commit or abort of every transaction in the step.
 */
function commandLog(connection: () => Connection): EffectSource {
  const seen: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        for (const row of summarizeMongoCommand(
          event.commandName,
          onTheWire(event.command),
        )) {
          const summary = row as Record<string, unknown>;
          // The row effects read whole collections in `_id` order after the
          // step. That read is the harness's; the service never sends it.
          if (
            summary.op === 'find' &&
            JSON.stringify(summary.filter) === '{}' &&
            JSON.stringify(summary.sort) === '{"_id":1}'
          ) {
            continue;
          }
          const collection = summary.collection;
          if (
            typeof collection === 'string' &&
            LOGGED_COLLECTIONS.has(collection)
          ) {
            seen.push({ ...summary, session: sessionOf(event.command) });
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

/** Every Nest level and `console` call in the step, in order. */
function everyLogLine(): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const lines = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map((arg) =>
          arg instanceof Error
            ? `${arg.name}: ${arg.message}`
            : typeof arg === 'string'
              ? arg
              : inspect(arg, { depth: 10 }),
        ),
      }));
      capture?.restore();
      capture = undefined;
      return lines;
    },
  };
}

const OFFERS = 'offers';
/** An offer that exists before the step, whose id the owner write reuses. */
const EXISTING_OFFER_ID = fixed(801);

function existingOffer(): Record<string, unknown> {
  return {
    _id: EXISTING_OFFER_ID,
    name: 'Existing offer',
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'policy media write commit, recorded service output (#6462 Part 7)',
  () => {
    jest.setTimeout(120_000);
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
    // Another client, for a step's own interleaved writes and validators: its
    // commands stay out of the step's command log, and its row changes stay
    // in the effects.
    let sideConnection: Connection;
    let warmFence: PolicyIntegrityFenceService;
    const mediaCalls: unknown[] = [];
    const ownerCalls: unknown[] = [];

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/policy-media-write/commit',
      ),
      {
        effects: {
          logs: redacted(everyLogLine()),
          mediaWriteCommands: redacted(
            labelledIds(
              stableChanges(
                changedRowsIn(conn, WRITE_COMMANDS, { omitInsertedId: true }),
              ),
            ),
          ),
          states: changedRowsIn(conn, STATES),
          registry: redacted(
            stableChanges(
              changedRowsIn(conn, REGISTRY, { omitInsertedId: true }),
            ),
          ),
          cleanups: redacted(
            stableChanges(
              changedRowsIn(conn, CLEANUPS, { omitInsertedId: true }),
            ),
          ),
          offers: stableChanges(changedRowsIn(conn, OFFERS)),
          commands: redacted(labelledIds(commandLog(conn))),
        },
      },
    );

    function makeFence(): PolicyIntegrityFenceService {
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
      return new PolicyIntegrityFenceService(
        adapter,
        adapter,
        new MongoTransactionAdapter(connection),
      );
    }

    type MediaOptions = {
      /** Runs inside the Put of this number (from 1), after it is recorded. */
      duringPut?: { nth: number; run: () => Promise<void> };
    };

    function mediaStandIn(options: MediaOptions) {
      let put = 0;
      return {
        prepareCommandOwned: async (
          upload: Express.Multer.File,
          folder: MediaFolder,
          ownerKey: string,
          attemptToken: string,
          keyPath?: string,
        ): Promise<PreparedCommandOwnedUpload> => {
          mediaCalls.push({
            call: 'prepareCommandOwned',
            file: upload.originalname,
            folder,
            ownerKey,
            attemptToken,
            ...(keyPath === undefined ? {} : { keyPath }),
          });
          return {
            file: upload,
            access: 'public',
            asset: plannedAsset(
              ownerKey,
              attemptToken,
              folder,
              upload.originalname,
            ),
          };
        },
        putCommandOwned: async (
          upload: PreparedCommandOwnedUpload,
          timeoutMs: number,
        ): Promise<CommandOwnedStoredMediaAsset> => {
          mediaCalls.push({
            call: 'putCommandOwned',
            object_key: upload.asset.object_key,
            timeoutMs,
          });
          put += 1;
          if (options.duringPut?.nth === put) await options.duringPut.run();
          return upload.asset;
        },
        deleteCommandOwnedStrict: async (asset: unknown, folder: unknown) => {
          const owned = asset as { object_key?: unknown };
          mediaCalls.push({
            call: 'deleteCommandOwnedStrict',
            object_key: owned.object_key,
            folder,
          });
        },
      };
    }

    /**
     * The service. #6462 Part 7 changes only this construction; every step
     * and every recording stays as main recorded it.
     */
    function makeService(options: MediaOptions = {}): PolicyMediaWriteService {
      const media = mediaStandIn(options);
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
        warmFence,
        cleanupAdapter,
        cleanupAdapter,
      );
      return new PolicyMediaWriteService(
        media as never,
        registry,
        cleanup,
        warmFence,
        new MongoPolicyMediaWriteAdapter(writeCommands),
        new MongoTransactionAdapter(connection),
      );
    }

    function writeInput(
      overrides: Partial<PolicyMediaWriteInput<RecordedOwner>> & {
        /**
         * Runs inside the owner commit with the session it was given, told
         * which run of the commit this is (from 1).
         */
        duringCommit?: (session: ClientSession, nth: number) => Promise<void>;
      } = {},
    ): PolicyMediaWriteInput<RecordedOwner> {
      const { duringCommit, ...input } = overrides;
      let commits = 0;
      return {
        requestKey: REQUEST_KEY,
        payloadHash: PAYLOAD_HASH,
        ownerType: 'offer',
        ownerId: OFFER_ID,
        operation: 'offer-update',
        uploads: [LOGO_UPLOAD],
        commit: async (assets, session) => {
          commits += 1;
          ownerCalls.push({
            call: 'commit',
            assets: Object.keys(assets)
              .sort()
              .map((role) => ({ role, object_key: assets[role].object_key })),
          });
          if (duringCommit) await duringCommit(session, commits);
          return OWNER;
        },
        readCommittedOwner: async () => {
          ownerCalls.push({ call: 'readCommittedOwner' });
          return OWNER;
        },
        ...input,
      };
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
      for (const collection of [WRITE_COMMANDS, REGISTRY]) {
        await sideConnection.db!.command({
          collMod: collection,
          validator: {},
        });
      }
    }

    async function resetMarker(): Promise<void> {
      await states.collection.deleteMany({});
      await states.collection.insertOne({
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: 2,
        write_epoch: 0,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
    }

    async function seed(
      rows: { offers?: Array<Record<string, unknown>> } = {},
    ): Promise<void> {
      mediaCalls.length = 0;
      ownerCalls.length = 0;
      generatedLabels.clear();
      await clearValidators();
      await Promise.all([
        writeCommands.collection.deleteMany({}),
        registries.collection.deleteMany({}),
        cleanups.collection.deleteMany({}),
        lifecycles.collection.deleteMany({}),
        categories.collection.deleteMany({}),
        offers.collection.deleteMany({}),
        brands.collection.deleteMany({}),
      ]);
      await resetMarker();
      for (const row of rows.offers ?? []) {
        await offers.collection.insertOne(row);
      }
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, DATABASE), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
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
      sideConnection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, DATABASE), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      await resetMarker();
      warmFence = makeFence();
      await warmFence.assertReady();
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      await sideConnection?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    /**
     * The step's answer, and every media and owner call it made. A prepare
     * names the attempt token, which is random.
     */
    async function withCalls(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return redactUuids({
        result,
        media: mediaCalls.splice(0),
        owner: ownerCalls.splice(0),
      });
    }

    const sideRows = (name: string) => sideConnection.collection(name);
    const execute = {
      service: 'PolicyMediaWriteService',
      method: 'execute',
    };

    /** Another worker starts compensating this step's command. */
    async function takenByAnotherWorker(): Promise<void> {
      await sideRows(WRITE_COMMANDS).updateOne(
        { request_key: REQUEST_KEY },
        {
          $set: {
            status: 'compensating',
            compensation_token: 'compensation-other',
          },
        },
      );
    }

    it('records the upload confirm matching nothing, and its write refused', async () => {
      await replay(
        '01-confirm-matches-nothing-after-another-worker-took-the-command',
        { ...execute, put: 'another worker starts compensating during it' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: { nth: 1, run: takenByAnotherWorker },
            }).execute(writeInput()),
          ),
        () => seed(),
      );
      await replay(
        '02-confirm-refused',
        { ...execute, store: 'a validator refuses a confirmed object' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setValidator(WRITE_COMMANDS, {
                    'planned_assets.upload_state': { $ne: 'confirmed' },
                  }),
              },
            }).execute(writeInput()),
          ),
        () => seed(),
      );
    });

    it('records the committing mark matching nothing, and its write refused', async () => {
      await replay(
        '03-committing-mark-matches-nothing-after-an-object-is-planned-again',
        {
          ...execute,
          uploads: ['logo', 'banner'],
          put: 'the logo is planned again during the second',
        },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 2,
                run: async () => {
                  await sideRows(WRITE_COMMANDS).updateOne(
                    { request_key: REQUEST_KEY },
                    { $set: { 'planned_assets.0.upload_state': 'planned' } },
                  );
                },
              },
            }).execute(writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] })),
          ),
        () => seed(),
      );
      await replay(
        '04-committing-mark-refused',
        { ...execute, store: 'a validator refuses the committing mark' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setValidator(WRITE_COMMANDS, {
                    status: { $ne: 'committing' },
                  }),
              },
            }).execute(writeInput()),
          ),
        () => seed(),
      );
    });

    it('records the commit failing at each of its steps', async () => {
      await replay(
        '05-commit-owned-read-finds-nothing',
        {
          ...execute,
          commit: 'another worker takes the command before it starts',
        },
        () =>
          withCalls(async () => {
            // The commit's first fence write starts its transaction. Just
            // before it, while no snapshot is taken, another worker takes the
            // command, so the owned read inside sees it gone.
            const fenceReady = warmFence.fenceReady.bind(warmFence) as (
              scope: unknown,
            ) => Promise<void>;
            let taken = false;
            const spy = jest
              .spyOn(warmFence, 'fenceReady')
              .mockImplementation((async (scope: unknown) => {
                const own = await sideRows(WRITE_COMMANDS).findOne({
                  request_key: REQUEST_KEY,
                });
                if (!taken && own?.status === 'committing') {
                  taken = true;
                  await takenByAnotherWorker();
                }
                return fenceReady(scope);
              }) as never);
            try {
              return await makeService().execute(writeInput());
            } finally {
              spy.mockRestore();
            }
          }),
        () => seed(),
      );
      await replay(
        '06-commit-registry-touch-refused',
        { ...execute, store: 'a validator refuses the registry touch' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setValidator(REGISTRY, {
                    $or: [
                      { state: { $ne: 'active' } },
                      { revision: { $lt: 2 } },
                    ],
                  }),
              },
            }).execute(writeInput()),
          ),
        () => seed(),
      );
      await replay(
        '07-commit-registry-conflict-at-the-touch',
        { ...execute, registry: 'the logo starts deleting during the Put' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: async () => {
                  await sideRows(REGISTRY).updateOne(
                    { url: urlOf('logo') },
                    { $set: { state: 'deleting' } },
                  );
                },
              },
            }).execute(writeInput()),
          ),
        () => seed(),
      );
      await replay(
        '08-commit-owner-write-raw-duplicate',
        {
          ...execute,
          commit: 'the owner write inserts an offer id that is taken',
        },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({
                duringCommit: async (session) => {
                  await offers.collection.insertOne(
                    {
                      _id: EXISTING_OFFER_ID,
                      name: 'Duplicate offer',
                      createdAt: RECORDED_AT,
                      updatedAt: RECORDED_AT,
                    },
                    { session },
                  );
                },
              }),
            ),
          ),
        () => seed({ offers: [existingOffer()] }),
      );
      await replay(
        '09-commit-claim-matches-nothing-after-the-owner-write-changed-the-command',
        {
          ...execute,
          commit:
            'the owner write marks the command compensating with its session',
        },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({
                duringCommit: async (session) => {
                  await writeCommands.collection.updateOne(
                    { request_key: REQUEST_KEY },
                    { $set: { status: 'compensating' } },
                    { session },
                  );
                },
              }),
            ),
          ),
        () => seed(),
      );
      await replay(
        '10-commit-claim-refused',
        { ...execute, store: 'a validator refuses the committed mark' },
        () =>
          withCalls(() =>
            makeService({
              duringPut: {
                nth: 1,
                run: () =>
                  setValidator(WRITE_COMMANDS, {
                    status: { $ne: 'committed' },
                  }),
              },
            }).execute(writeInput()),
          ),
        () => seed(),
      );
    });

    it('records a write conflict that runs the commit again, owner write included', async () => {
      await replay(
        '11-commit-write-conflict-runs-the-owner-write-again',
        {
          ...execute,
          commit:
            'another writer changes the command during the first owner write',
        },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({
                duringCommit: async (_session, nth) => {
                  if (nth !== 1) return;
                  await sideRows(WRITE_COMMANDS).updateOne(
                    { request_key: REQUEST_KEY },
                    { $set: { last_error: 'another writer touched it' } },
                  );
                },
              }),
            ),
          ),
        () => seed(),
      );
    });
  },
);
