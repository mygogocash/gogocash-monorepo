import { createHash } from 'node:crypto';
import path from 'node:path';
import { inspect } from 'node:util';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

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
import { createFailingView } from 'src/test-support/mongo-port-contract';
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
 * #6462 Part 6. What `PolicyMediaWriteService` itself returns, logs and
 * writes, recorded on the service before its replay, stale and owned reads,
 * the expired-command recovery claim, the failure-resolution claim and the
 * pre-Put journal move behind `PolicyMediaWritePort`. The Part 1 route
 * recordings never reach this service: it has no route.
 *
 * `execute` runs end to end: the replay read, the journal, the Put (a
 * `StoredMediaService` stand-in), the confirm and committing marks, the
 * commit, and the failure resolution from the primary with its compensation
 * (the real cleanup service). Both duplicates the journal can meet are
 * recorded: the request key taken after the replay read (the store's own
 * E11000) and a media URL registered with another identity (the registry's
 * 409). `recoverExpiredCommands` and its scheduled run are recorded with
 * each status and lease branch of the stale list.
 *
 * Each command keeps its session: `no transaction`, `starts a transaction`
 * or `in the transaction`, and the commit or abort that ends it. `lsid`,
 * `txnNumber` and `$db` are dropped, and an insert drops its `_id`. Attempt,
 * compensation and delete tokens are random, so they read `<random uuid>`.
 * A server-made id reads `generated-<n>`, numbered within each step. A
 * step's own interleaved write, and every validator it sets, goes through a
 * second client, so it stays out of the command log. Row effects sort each
 * row's keys: the server orders an upserted row's fields as it likes.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const MINUTE = 60_000;
const WRITE_COMMANDS = 'policy_media_write_commands';
const WRITE_COMMANDS_FAILING = 'policy_media_write_commands_failing';
const STATES = 'policy_integrity_states';
const REGISTRY = 'policy_media_asset_registry';
const CLEANUPS = 'policy_media_cleanup';
const LOGGED_COLLECTIONS = new Set([
  WRITE_COMMANDS,
  WRITE_COMMANDS_FAILING,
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
const OTHER_PAYLOAD_HASH = '6'.repeat(64);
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

function urlHash(url: string): string {
  return createHash('sha256').update(url).digest('hex');
}

/** A registry row for `url` that another write registered. */
function registryRowOfAnother(
  id: Types.ObjectId,
  url: string,
): Record<string, unknown> {
  return {
    _id: id,
    url_hash: urlHash(url),
    url,
    state: 'active',
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: 'offer-update:another-request:logo',
    owner_attempt_token: 'attempt-another',
    bucket: 'media',
    object_key: 'brands/offer-update:another-request:logo/another.png',
    content_sha256: 'f'.repeat(64),
    original_name: 'another.png',
    content_type: 'image/png',
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

/** A stored media write command, as an earlier attempt left it. */
function storedCommand(
  id: Types.ObjectId,
  serial: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    request_key: `offer-update:recover-${serial}`,
    payload_hash: PAYLOAD_HASH,
    owner_type: 'offer',
    owner_id: OFFER_ID,
    operation: 'offer-update',
    status: 'uploading',
    attempt_token: `attempt-${serial}`,
    lease_expires_at: new Date(RECORDED_AT.getTime() - MINUTE),
    attempts: 1,
    planned_assets: [],
    createdAt: new Date(RECORDED_AT.getTime() - 10 * MINUTE),
    updatedAt: new Date(RECORDED_AT.getTime() - 10 * MINUTE),
    ...overrides,
  };
}

/** The command of this step's own request, as an earlier try left it. */
function replayCommand(
  id: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return storedCommand(id, 0, {
    request_key: REQUEST_KEY,
    attempt_token: 'attempt-earlier',
    ...overrides,
  });
}

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function redactUuids(value: unknown): unknown {
  if (typeof value === 'string') {
    return UUID.test(value) ? '<random uuid>' : value;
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

/** What a step's model hooks do: each runs once, then clears itself. */
type StepHooks = {
  /** Runs after the first `find` on the hooked model has answered. */
  afterFind?: () => Promise<void>;
  /** The owned read (request, payload and attempt, no status) fails with it. */
  ownedReadFailure?: Error;
};

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'policy media write, recorded service output (#6462 Part 6)',
  () => {
    jest.setTimeout(120_000);
    const database = `recorded_policy_media_write_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    let policies: Model<Policy>;
    let sources: Model<PolicyCategorySource>;
    let states: Model<PolicyIntegrityState>;
    let lifecycles: Model<PolicyLifecycleCommand>;
    let writeCommands: Model<PolicyMediaWriteCommand>;
    let failingWriteCommands: Model<PolicyMediaWriteCommand>;
    let hookedWriteCommands: Model<PolicyMediaWriteCommand>;
    let cleanups: Model<PolicyMediaCleanup>;
    let registries: Model<PolicyMediaAssetRegistry>;
    // Another client, for a step's own interleaved writes and validators: its
    // commands stay out of the step's command log, and its row changes stay
    // in the effects.
    let sideConnection: Connection;
    let warmFence: PolicyIntegrityFenceService;
    const mediaCalls: unknown[] = [];
    const ownerCalls: unknown[] = [];
    const hooks: StepHooks = {};

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/policy-media-write'),
      {
        effects: {
          logs: everyLogLine(),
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
      /** Runs inside the first prepare, after it is recorded. */
      duringPrepare?: () => Promise<void>;
      /** Runs inside the first Put, after it is recorded. */
      duringPut?: () => Promise<void>;
      /** The first Put throws this. */
      putFailure?: Error;
    };

    function mediaStandIn(options: MediaOptions) {
      let prepared = 0;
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
          prepared += 1;
          if (prepared === 1 && options.duringPrepare) {
            await options.duringPrepare();
          }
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
          if (put === 1 && options.duringPut) await options.duringPut();
          if (put === 1 && options.putFailure) throw options.putFailure;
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
     * The service on its port. #6462 Part 6 changed only this construction;
     * every step and every recording stayed as main recorded it.
     */
    function makeService(
      options: MediaOptions & {
        writeCommandModel?: Model<PolicyMediaWriteCommand>;
        fence?: PolicyIntegrityFenceService;
      } = {},
    ): PolicyMediaWriteService {
      const fence = options.fence ?? warmFence;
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
        fence,
        cleanupAdapter,
        cleanupAdapter,
      );
      const commandModel = options.writeCommandModel ?? writeCommands;
      return new PolicyMediaWriteService(
        connection,
        commandModel as never,
        media as never,
        registry,
        cleanup,
        fence,
        new MongoPolicyMediaWriteAdapter(commandModel),
        new MongoTransactionAdapter(connection),
      );
    }

    function writeInput(
      overrides: Partial<PolicyMediaWriteInput<RecordedOwner>> & {
        /** What the owner commit answers: the owner, or nothing. */
        commitAnswer?: 'owner' | 'nothing';
        commitFailure?: Error;
        /** What the committed-owner read answers. */
        ownerRead?: 'owner' | 'nothing' | Error;
      } = {},
    ): PolicyMediaWriteInput<RecordedOwner> {
      const {
        commitAnswer = 'owner',
        commitFailure,
        ownerRead = 'owner',
        ...input
      } = overrides;
      return {
        requestKey: REQUEST_KEY,
        payloadHash: PAYLOAD_HASH,
        ownerType: 'offer',
        ownerId: OFFER_ID,
        operation: 'offer-update',
        uploads: [LOGO_UPLOAD],
        commit: async (assets) => {
          ownerCalls.push({
            call: 'commit',
            assets: Object.keys(assets)
              .sort()
              .map((role) => ({ role, object_key: assets[role].object_key })),
          });
          if (commitFailure) throw commitFailure;
          return (commitAnswer === 'owner'
            ? OWNER
            : undefined) as unknown as RecordedOwner;
        },
        readCommittedOwner: async () => {
          ownerCalls.push({ call: 'readCommittedOwner' });
          if (ownerRead instanceof Error) throw ownerRead;
          return ownerRead === 'owner' ? OWNER : null;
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

    async function resetMarker(status = 'ready'): Promise<void> {
      await states.collection.deleteMany({});
      await states.collection.insertOne({
        _id: STATE_ID,
        key: 'category-integrity',
        status,
        migration_version: 2,
        write_epoch: 0,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
    }

    async function seed(
      rows: {
        writeCommands?: Array<Record<string, unknown>>;
        registries?: Array<Record<string, unknown>>;
        offers?: Array<Record<string, unknown>>;
        marker?: string;
        commandValidator?: Record<string, unknown>;
        registryValidator?: Record<string, unknown>;
        hooks?: StepHooks;
      } = {},
    ): Promise<void> {
      mediaCalls.length = 0;
      ownerCalls.length = 0;
      generatedLabels.clear();
      delete hooks.afterFind;
      delete hooks.ownedReadFailure;
      Object.assign(hooks, rows.hooks ?? {});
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
      await resetMarker(rows.marker);
      for (const row of rows.writeCommands ?? []) {
        // An override of `undefined` means the field is absent, not null.
        const stored = Object.fromEntries(
          Object.entries(row).filter(([, value]) => value !== undefined),
        );
        await writeCommands.collection.insertOne(stored);
      }
      for (const row of rows.registries ?? []) {
        await registries.collection.insertOne(row);
      }
      for (const row of rows.offers ?? []) {
        await offers.collection.insertOne(row);
      }
      if (rows.commandValidator) {
        await setValidator(WRITE_COMMANDS, rows.commandValidator);
      }
      if (rows.registryValidator) {
        await setValidator(REGISTRY, rows.registryValidator);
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
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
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
      await createFailingView(
        connection,
        WRITE_COMMANDS,
        WRITE_COMMANDS_FAILING,
      );
      failingWriteCommands = connection.model(
        'PolicyMediaWriteCommandFailing',
        PolicyMediaWriteCommandSchema,
        WRITE_COMMANDS_FAILING,
      );
      // The same collection, through a schema copy whose query hooks run a
      // step's seam. The service before #6462 Part 6 and the adapter after
      // it hold this model object, so the seam sits in the same place.
      const hookedSchema = PolicyMediaWriteCommandSchema.clone();
      hookedSchema.post('find', async function afterFind() {
        const hook = hooks.afterFind;
        delete hooks.afterFind;
        if (hook) await hook();
      });
      hookedSchema.pre('findOne', function ownedReadFailure() {
        const filter = this.getFilter() as Record<string, unknown>;
        const failure = hooks.ownedReadFailure;
        if (
          failure &&
          filter.attempt_token !== undefined &&
          filter.status === undefined
        ) {
          delete hooks.ownedReadFailure;
          throw failure;
        }
      });
      hookedWriteCommands = connection.model(
        'PolicyMediaWriteCommandHooked',
        hookedSchema,
        WRITE_COMMANDS,
      ) as unknown as Model<PolicyMediaWriteCommand>;
      sideConnection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      await resetMarker();
      warmFence = makeFence();
      await warmFence.assertReady();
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

    const call = (method: string, extra: Record<string, unknown> = {}) => ({
      service: 'PolicyMediaWriteService',
      method,
      ...extra,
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
    const execute = call('execute');

    it('records execute answering from the replay read', async () => {
      await replay(
        '01-execute-replay-committed-returns-the-owner',
        { ...execute, replay: 'committed, same payload' },
        () => withCalls(() => makeService().execute(writeInput())),
        () =>
          seed({
            writeCommands: [
              replayCommand(fixed(101), {
                status: 'committed',
                lease_expires_at: undefined,
              }),
            ],
          }),
      );
      await replay(
        '02-execute-replay-committed-owner-not-read-back',
        { ...execute, replay: 'committed, owner read answers nothing' },
        () =>
          withCalls(() =>
            makeService().execute(writeInput({ ownerRead: 'nothing' })),
          ),
        () =>
          seed({
            writeCommands: [
              replayCommand(fixed(102), {
                status: 'committed',
                lease_expires_at: undefined,
              }),
            ],
          }),
      );
      await replay(
        '03-execute-replay-still-running',
        { ...execute, replay: 'uploading, same payload' },
        () => withCalls(() => makeService().execute(writeInput())),
        () => seed({ writeCommands: [replayCommand(fixed(103))] }),
      );
      await replay(
        '04-execute-replay-another-payload',
        { ...execute, replay: 'committed, another payload' },
        () => withCalls(() => makeService().execute(writeInput())),
        () =>
          seed({
            writeCommands: [
              replayCommand(fixed(104), {
                status: 'committed',
                payload_hash: OTHER_PAYLOAD_HASH,
              }),
            ],
          }),
      );
      await replay(
        '05-execute-replay-read-store-failure',
        { ...execute, store: 'failing view' },
        () =>
          withCalls(() =>
            makeService({ writeCommandModel: failingWriteCommands }).execute(
              writeInput(),
            ),
          ),
        () => seed({}),
      );
    });

    it('records execute refusing an invalid input before any read', async () => {
      await replay(
        '06-execute-invalid-request-key',
        { ...execute, requestKey: 'short' },
        () =>
          withCalls(() =>
            makeService().execute(writeInput({ requestKey: 'short' })),
          ),
        () => seed({}),
      );
      await replay(
        '07-execute-invalid-payload-hash',
        { ...execute, payloadHash: 'not hex' },
        () =>
          withCalls(() =>
            makeService().execute(writeInput({ payloadHash: 'not hex' })),
          ),
        () => seed({}),
      );
      await replay(
        '08-execute-invalid-asset-role',
        { ...execute, role: 'Logo!' },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({ uploads: [{ ...LOGO_UPLOAD, role: 'Logo!' }] }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '09-execute-duplicate-asset-role',
        { ...execute, roles: ['logo', 'logo'] },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({ uploads: [LOGO_UPLOAD, LOGO_UPLOAD] }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '10-execute-update-without-uploads',
        { ...execute, operation: 'offer-update', uploads: 0 },
        () =>
          withCalls(() => makeService().execute(writeInput({ uploads: [] }))),
        () => seed({}),
      );
      await replay(
        '11-execute-marker-not-ready',
        { ...execute, marker: 'applying', fence: 'cold' },
        () =>
          withCalls(() =>
            makeService({ fence: makeFence() }).execute(writeInput()),
          ),
        () => seed({ marker: 'applying' }),
      );
    });

    it('records execute journaling, uploading and committing a new write', async () => {
      await replay(
        '12-execute-one-upload-commits',
        { ...execute, uploads: ['logo'] },
        () => withCalls(() => makeService().execute(writeInput())),
        () => seed({}),
      );
      await replay(
        '13-execute-two-uploads-commit',
        { ...execute, uploads: ['logo', 'banner'], keyPath: 'banner' },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({
                uploads: [
                  LOGO_UPLOAD,
                  { ...BANNER_UPLOAD, keyPath: 'tiktok-shop/offer/banner' },
                ],
              }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '14-execute-offer-create-without-uploads-commits',
        { ...execute, operation: 'offer-create', uploads: 0 },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({ operation: 'offer-create', uploads: [] }),
            ),
          ),
        () => seed({}),
      );
    });

    it('records the journal refusing a write before any upload', async () => {
      await replay(
        '20-journal-request-key-taken-after-the-replay-read',
        {
          ...execute,
          hook: 'another try journals the same request key during prepare',
        },
        () =>
          withCalls(() =>
            makeService({
              duringPrepare: async () => {
                await sideRows(WRITE_COMMANDS).insertOne(
                  replayCommand(fixed(201), {
                    attempt_token: 'attempt-concurrent',
                    lease_expires_at: new Date(
                      RECORDED_AT.getTime() + 2 * MINUTE,
                    ),
                  }),
                );
              },
            }).execute(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '21-journal-media-url-taken-by-another-identity',
        { ...execute, registry: 'the logo URL is registered to another write' },
        () => withCalls(() => makeService().execute(writeInput())),
        () =>
          seed({
            registries: [registryRowOfAnother(fixed(211), urlOf('logo'))],
          }),
      );
      await replay(
        '22-journal-second-media-url-taken',
        {
          ...execute,
          uploads: ['logo', 'banner'],
          registry: 'the banner URL is registered to another write',
        },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({ uploads: [LOGO_UPLOAD, BANNER_UPLOAD] }),
            ),
          ),
        () =>
          seed({
            registries: [registryRowOfAnother(fixed(221), urlOf('banner'))],
          }),
      );
      await replay(
        '23-journal-marker-changed-before-the-journal',
        { ...execute, hook: 'the marker leaves ready during prepare' },
        () =>
          withCalls(() =>
            makeService({
              duringPrepare: async () => {
                await sideRows(STATES).updateOne(
                  { _id: STATE_ID },
                  { $set: { status: 'applying' } },
                );
              },
            }).execute(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '24-journal-command-insert-refused',
        { ...execute, store: 'a validator refuses the command insert' },
        () => withCalls(() => makeService().execute(writeInput())),
        () =>
          seed({
            commandValidator: { request_key: { $ne: REQUEST_KEY } },
          }),
      );
      await replay(
        '25-journal-registry-write-refused',
        { ...execute, store: 'a validator refuses the logo registry row' },
        () => withCalls(() => makeService().execute(writeInput())),
        () =>
          seed({
            registryValidator: { url_hash: { $ne: urlHash(urlOf('logo')) } },
          }),
      );
    });

    it('records a failed write resolved from the primary', async () => {
      const putFailure = () => new Error('Put response lost');
      await replay(
        '30-execute-put-failure-compensates',
        { ...execute, put: 'fails' },
        () =>
          withCalls(() =>
            makeService({ putFailure: putFailure() }).execute(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '31-execute-put-failure-cleanup-stays-pending',
        { ...execute, put: 'fails', offer: 'still references the logo' },
        () =>
          withCalls(() =>
            makeService({ putFailure: putFailure() }).execute(writeInput()),
          ),
        () =>
          seed({
            offers: [
              {
                _id: fixed(311),
                name: 'Referencing offer',
                logo: urlOf('logo'),
                createdAt: RECORDED_AT,
                updatedAt: RECORDED_AT,
              },
            ],
          }),
      );
      await replay(
        '32-execute-commit-failure-compensates',
        { ...execute, commit: 'the owner write fails' },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({
                commitFailure: new Error('the owner write was refused'),
              }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '33-execute-commit-without-owner-reads-the-committed-owner',
        { ...execute, commit: 'answers no owner' },
        () =>
          withCalls(() =>
            makeService().execute(writeInput({ commitAnswer: 'nothing' })),
          ),
        () => seed({}),
      );
      await replay(
        '34-execute-committed-owner-missing',
        {
          ...execute,
          commit: 'answers no owner',
          ownerRead: 'answers nothing',
        },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({ commitAnswer: 'nothing', ownerRead: 'nothing' }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '35-execute-committed-owner-read-fails',
        { ...execute, commit: 'answers no owner', ownerRead: 'throws' },
        () =>
          withCalls(() =>
            makeService().execute(
              writeInput({
                commitAnswer: 'nothing',
                ownerRead: new Error('the owner read failed'),
              }),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '36-execute-command-gone-after-put-failure',
        { ...execute, put: 'fails', hook: 'the command is deleted during Put' },
        () =>
          withCalls(() =>
            makeService({
              putFailure: putFailure(),
              duringPut: async () => {
                await sideRows(WRITE_COMMANDS).deleteOne({
                  request_key: REQUEST_KEY,
                });
              },
            }).execute(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '37-execute-owned-read-fails',
        { ...execute, put: 'fails', store: 'the owned read fails' },
        () =>
          withCalls(() =>
            makeService({
              putFailure: putFailure(),
              writeCommandModel: hookedWriteCommands,
            }).execute(writeInput()),
          ),
        () =>
          seed({
            hooks: {
              ownedReadFailure: new Error('the primary did not answer'),
            },
          }),
      );
      await replay(
        '38-execute-claim-lost-to-another-worker',
        {
          ...execute,
          put: 'fails',
          hook: 'another worker starts compensating during Put',
        },
        () =>
          withCalls(() =>
            makeService({
              putFailure: putFailure(),
              duringPut: async () => {
                await sideRows(WRITE_COMMANDS).updateOne(
                  { request_key: REQUEST_KEY },
                  {
                    $set: {
                      status: 'compensating',
                      compensation_token: 'compensation-other',
                    },
                  },
                );
              },
            }).execute(writeInput()),
          ),
        () => seed({}),
      );
      await replay(
        '39-execute-claim-refused',
        {
          ...execute,
          put: 'fails',
          store: 'a validator refuses the compensating mark',
        },
        () =>
          withCalls(() =>
            makeService({
              putFailure: putFailure(),
              duringPut: async () => {
                await setValidator(WRITE_COMMANDS, {
                  status: { $ne: 'compensating' },
                });
              },
            }).execute(writeInput()),
          ),
        () => seed({}),
      );
    });

    const recover = call('recoverExpiredCommands');

    it('records the expired-command recovery', async () => {
      await replay(
        '40-recover-each-expired-status',
        {
          ...recover,
          limit: 'default',
          expired: [
            'uploading',
            'committing at now',
            'compensating with a token',
            'compensating without a token',
            'uploading without a lease',
          ],
          kept: ['uploading, lease ahead', 'committed', 'failed'],
        },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(401), 401),
              storedCommand(fixed(402), 402, {
                status: 'committing',
                lease_expires_at: RECORDED_AT,
              }),
              storedCommand(fixed(403), 403, {
                status: 'compensating',
                compensation_token: 'compensation-old',
              }),
              storedCommand(fixed(404), 404, { status: 'compensating' }),
              storedCommand(fixed(405), 405, { lease_expires_at: undefined }),
              storedCommand(fixed(406), 406, {
                lease_expires_at: new Date(RECORDED_AT.getTime() + MINUTE),
              }),
              storedCommand(fixed(407), 407, { status: 'committed' }),
              storedCommand(fixed(408), 408, { status: 'failed' }),
            ],
          }),
      );
      await replay(
        '41-recover-limit-zero-reads-one',
        { ...recover, limit: 0 },
        () => withCalls(() => makeService().recoverExpiredCommands(0)),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(411), 411),
              storedCommand(fixed(412), 412),
            ],
          }),
      );
      await replay(
        '42-recover-limit-over-the-cap-reads-one-hundred',
        { ...recover, limit: 1000 },
        () => withCalls(() => makeService().recoverExpiredCommands(1000)),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(421), 421),
              storedCommand(fixed(422), 422),
            ],
          }),
      );
      await replay(
        '43-recover-skips-a-row-without-an-attempt-token',
        { ...recover, expired: ['no attempt token', 'uploading'] },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(431), 431, { attempt_token: undefined }),
              storedCommand(fixed(432), 432),
            ],
          }),
      );
      await replay(
        '44-recover-claim-lost-after-the-list',
        { ...recover, hook: 'another worker renews the lease after the list' },
        () =>
          withCalls(() =>
            makeService({
              writeCommandModel: hookedWriteCommands,
            }).recoverExpiredCommands(),
          ),
        () =>
          seed({
            writeCommands: [storedCommand(fixed(441), 441)],
            hooks: {
              afterFind: async () => {
                await sideRows(WRITE_COMMANDS).updateOne(
                  { _id: oid(441) },
                  {
                    $set: {
                      lease_expires_at: new Date(
                        RECORDED_AT.getTime() + 2 * MINUTE,
                      ),
                    },
                  },
                );
              },
            },
          }),
      );
      await replay(
        '45-recover-list-store-failure',
        { ...recover, store: 'failing view' },
        () =>
          withCalls(() =>
            makeService({
              writeCommandModel: failingWriteCommands,
            }).recoverExpiredCommands(),
          ),
        () => seed({ writeCommands: [storedCommand(fixed(451), 451)] }),
      );
      await replay(
        '46-recover-claim-refused',
        { ...recover, store: 'a validator refuses the compensating mark' },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [storedCommand(fixed(461), 461)],
            commandValidator: { status: { $ne: 'compensating' } },
          }),
      );
      await replay(
        '47-recover-marker-changed',
        { ...recover, marker: 'applying', fence: 'warm' },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [storedCommand(fixed(471), 471)],
            marker: 'applying',
          }),
      );
      await replay(
        '48-recover-claims-a-compensation-with-a-planned-object',
        { ...recover, planned_assets: ['logo, confirmed'] },
        () => withCalls(() => makeService().recoverExpiredCommands()),
        () =>
          seed({
            writeCommands: [
              storedCommand(fixed(481), 481, {
                planned_assets: [
                  {
                    role: 'logo',
                    folder: MEDIA_FOLDER.BRANDS,
                    asset: plannedAsset(
                      'offer-update:recover-481:logo',
                      'attempt-481',
                      MEDIA_FOLDER.BRANDS,
                      'logo.png',
                    ),
                    upload_state: 'confirmed',
                  },
                ],
              }),
            ],
          }),
      );
    });

    it('records the scheduled recovery and its log lines', async () => {
      const scheduled = call('recoverExpiredCommandsOnSchedule');
      const saved = {
        cron: process.env.CRON_ENABLED,
        lock: process.env.SCHEDULER_LOCK_ENABLED,
      };
      const restore = () => {
        if (saved.cron === undefined) delete process.env.CRON_ENABLED;
        else process.env.CRON_ENABLED = saved.cron;
        if (saved.lock === undefined) delete process.env.SCHEDULER_LOCK_ENABLED;
        else process.env.SCHEDULER_LOCK_ENABLED = saved.lock;
      };
      try {
        process.env.CRON_ENABLED = 'true';
        delete process.env.SCHEDULER_LOCK_ENABLED;
        await replay(
          '50-scheduled-recovery-logs-the-count',
          { ...scheduled, expired: 1 },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () => seed({ writeCommands: [storedCommand(fixed(501), 501)] }),
        );
        await replay(
          '51-scheduled-recovery-logs-a-failure',
          { ...scheduled, store: 'a validator refuses the compensating mark' },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () =>
            seed({
              writeCommands: [storedCommand(fixed(511), 511)],
              commandValidator: { status: { $ne: 'compensating' } },
            }),
        );
        await replay(
          '52-scheduled-recovery-quiet-when-nothing-expired',
          { ...scheduled, expired: 0 },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () =>
            seed({
              writeCommands: [
                storedCommand(fixed(521), 521, {
                  lease_expires_at: new Date(RECORDED_AT.getTime() + MINUTE),
                }),
              ],
            }),
        );
        process.env.CRON_ENABLED = 'false';
        await replay(
          '53-scheduled-recovery-off',
          { ...scheduled, CRON_ENABLED: 'false' },
          () =>
            withCalls(() => makeService().recoverExpiredCommandsOnSchedule()),
          () => seed({ writeCommands: [storedCommand(fixed(531), 531)] }),
        );
      } finally {
        restore();
      }
    });
  },
);
