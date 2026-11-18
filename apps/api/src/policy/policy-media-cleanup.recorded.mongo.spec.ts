import { createHash } from 'node:crypto';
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
import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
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
 * #6462 Part 4. What `PolicyMediaCleanupService` itself returns, logs and
 * writes, recorded on the service before its journals, reads, `quarantine`
 * and `release` move behind `PolicyMediaCleanupPort`: the three journal
 * writes (in a caller's session and with none), the pending reads of one
 * request and of the retry batch, the two owner-proof reads, the quarantine
 * and release transactions, their lost fences, and the invalid-input and
 * store-failure answers. The Part 1 route recordings never reach these.
 *
 * #6462 Part 5 adds steps 30 to 57, recorded on the service before its
 * compensations and the worker's claim, finish and failure transactions move
 * behind the port: each compensation's delete, lost ownership, pending
 * cleanup, lost fence, refused journal and store failure; the claim refused
 * as untracked, referenced or busy, or for a row no longer pending; a failed
 * delete; and the lost finish and failure fences. A step's own interleaved
 * write goes through a second client, so it stays out of the command log.
 *
 * Each command keeps its session: `no transaction`, `starts a transaction`
 * or `in the transaction`, and the commit or abort that ends it. `lsid`,
 * `txnNumber` and `$db` are dropped. Rows the journal upsert inserts have a
 * server-made `_id`, so their effect rows leave it out and an output names
 * it `generated-<n>` in order of first sight. A delete claim's token is
 * random, so it reads `<random uuid>`.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const CLEANUPS = 'policy_media_cleanup';
const CLEANUPS_FAILING = 'policy_media_cleanup_failing';
const LIFECYCLES = 'policy_lifecycle_commands';
const LIFECYCLES_FAILING = 'policy_lifecycle_commands_failing';
const WRITE_COMMANDS = 'policy_media_write_commands';
const WRITE_COMMANDS_FAILING = 'policy_media_write_commands_failing';
const STATES = 'policy_integrity_states';
const LOGGED_COLLECTIONS = new Set([
  CLEANUPS,
  CLEANUPS_FAILING,
  STATES,
  LIFECYCLES,
  LIFECYCLES_FAILING,
  WRITE_COMMANDS,
  WRITE_COMMANDS_FAILING,
  'policy_media_asset_registry',
]);

function oid(serial: number): Types.ObjectId {
  return new Types.ObjectId(
    `6462400000000000000${String(serial).padStart(5, '0')}`,
  );
}

const STATE_ID = oid(1);
const CATEGORY_ID = oid(2);
const OFFER_ID = oid(3);
const BRAND_ID = oid(4);
const FIXED_IDS = new Set<string>();

function fixed(serial: number): Types.ObjectId {
  const id = oid(serial);
  FIXED_IDS.add(id.toHexString());
  return id;
}
[STATE_ID, CATEGORY_ID, OFFER_ID, BRAND_ID].forEach((id) =>
  FIXED_IDS.add(id.toHexString()),
);

function ownedAsset(
  ownerKey: string,
  attempt: string,
  name: string,
  sha: string,
  folder = 'categories',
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

const ASSET_A = ownedAsset('aggregate-a', 'attempt-a', 'a.png', 'a'.repeat(64));
const ASSET_B = ownedAsset('aggregate-a', 'attempt-a', 'b.png', 'b'.repeat(64));
const ASSET_OFFER = ownedAsset(
  'offer-write-1',
  'attempt-o',
  'offer.png',
  'e'.repeat(64),
  'brand-banners',
);
const LEGACY_URL = 'https://legacy.example/logo.png';

function legacyAssetFor(url: string) {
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

function cleanupRow(
  id: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    owner_type: 'category',
    owner_id: CATEGORY_ID,
    category_id: CATEGORY_ID,
    request_key: 'cleanup-request-r',
    payload_hash: 'c'.repeat(64),
    attempt_token: 'cleanup-attempt-r',
    reason: 'replaced-after-commit',
    asset: ASSET_A,
    status: 'pending',
    attempts: 0,
    reconciliation_required: false,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...overrides,
  };
}

function lifecycleCommand(
  id: Types.ObjectId,
  asset: CommandOwnedStoredMediaAsset,
  status: string,
): Record<string, unknown> {
  return {
    _id: id,
    request_key: asset.owner_key,
    payload_hash: 'd'.repeat(64),
    category_id: CATEGORY_ID,
    operation: 'aggregate-save',
    status,
    attempt_token: asset.owner_attempt_token,
    attempts: 1,
    upload_state: 'confirmed',
    planned_asset: asset,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

function mediaWriteCommand(
  id: Types.ObjectId,
  asset: CommandOwnedStoredMediaAsset,
  status: string,
): Record<string, unknown> {
  return {
    _id: id,
    request_key: asset.owner_key,
    payload_hash: 'f'.repeat(64),
    owner_type: 'offer',
    owner_id: OFFER_ID,
    operation: 'offer-update',
    status,
    attempt_token: asset.owner_attempt_token,
    attempts: 1,
    planned_assets: [
      {
        role: 'logo',
        folder: 'brands',
        asset: { ...asset, object_key: `${asset.object_key}.decoy` },
        upload_state: 'confirmed',
      },
      {
        role: 'banner',
        folder: 'brand-banners',
        asset,
        upload_state: 'planned',
      },
    ],
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

function registryRow(
  id: Types.ObjectId,
  asset: CommandOwnedStoredMediaAsset,
): Record<string, unknown> {
  return {
    _id: id,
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
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

/**
 * #6462 Part 5: an object a media write command planned before its upload,
 * and one a policy lifecycle command planned. Each command is its own owner
 * proof while it compensates.
 */
const ASSET_W = ownedAsset(
  'offer-write-w',
  'attempt-w',
  'w.png',
  '1'.repeat(64),
  'brand-banners',
);
const ASSET_L = ownedAsset(
  'aggregate-save-l',
  'attempt-l',
  'l.png',
  '2'.repeat(64),
);

function compensatingMediaWrite(
  id: Types.ObjectId,
  assets: Array<Record<string, unknown>>,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    request_key: ASSET_W.owner_key,
    payload_hash: '3'.repeat(64),
    owner_type: 'offer',
    owner_id: OFFER_ID,
    operation: 'offer-update',
    status: 'compensating',
    attempt_token: ASSET_W.owner_attempt_token,
    compensation_token: 'compensation-w',
    lease_expires_at: new Date('2026-11-15T05:02:00.000Z'),
    attempts: 1,
    planned_assets: assets.map((asset, index) => ({
      role: index === 0 ? 'banner' : `banner-${index}`,
      folder: 'brand-banners',
      asset,
      upload_state: 'planned',
    })),
    last_error: 'The media write failed before its commit',
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...overrides,
  };
}

function compensatingLifecycle(
  id: Types.ObjectId,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    request_key: ASSET_L.owner_key,
    payload_hash: '4'.repeat(64),
    category_id: CATEGORY_ID,
    operation: 'aggregate-save',
    status: 'compensating',
    attempt_token: ASSET_L.owner_attempt_token,
    compensation_token: 'compensation-l',
    compensation_claimed_at: RECORDED_AT,
    lease_expires_at: new Date('2026-11-15T05:02:00.000Z'),
    attempts: 1,
    upload_state: 'confirmed',
    planned_asset: ASSET_L,
    last_error: 'The aggregate save failed before its commit',
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...overrides,
  };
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

const generatedLabels = new Map<string, string>();

/** A server-made ObjectId reads `generated-<n>`; a seeded one keeps its hex. */
function labelled(value: unknown): unknown {
  if (value instanceof Types.ObjectId) {
    const hex = value.toHexString();
    if (FIXED_IDS.has(hex)) return value;
    let label = generatedLabels.get(hex);
    if (!label) {
      label = `generated-${generatedLabels.size + 1}`;
      generatedLabels.set(hex, label);
    }
    return label;
  }
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(labelled);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = labelled(inner);
    }
    return out;
  }
  return value;
}

/**
 * A server-made ObjectId in the command log reads as its `generated-<n>`
 * label, the same one an output gives it; a seeded one keeps its hex. A
 * worker that claims a row the step's own journal inserted sends that `_id`
 * (#6462 Part 5). Steps 01 to 25 send no such id.
 */
function labelledCommandIds(source: EffectSource): EffectSource {
  const relabel = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(relabel);
    if (!value || typeof value !== 'object') return value;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && typeof record.$oid === 'string') {
      const hex = record.$oid;
      if (FIXED_IDS.has(hex)) return record;
      let label = generatedLabels.get(hex);
      if (!label) {
        label = `generated-${generatedLabels.size + 1}`;
        generatedLabels.set(hex, label);
      }
      return { $oid: label };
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
    // A store error: its message names this run's random database.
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
 * The server orders an upserted row's fields as it likes, so rows whose
 * `_id` is left out sort by their content with the keys sorted.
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
 * sent, and an `undefined` value becomes `null` as the driver serializes it
 * (`ignoreUndefined` is off).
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
 * The cleanup's commands on its collections, each with its session, plus
 * the commit or abort of every transaction in the step.
 */
function cleanupCommandLog(connection: () => Connection): EffectSource {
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
            seen.push({
              ...(row as Record<string, unknown>),
              session: sessionOf(event.command),
            });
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

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'policy media cleanup, recorded service output (#6462 Part 4)',
  () => {
    jest.setTimeout(120_000);
    const database = `recorded_policy_cleanup_${process.pid}_${Date.now()}`;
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
    let failingCleanups: Model<PolicyMediaCleanup>;
    let failingLifecycles: Model<PolicyLifecycleCommand>;
    let failingWriteCommands: Model<PolicyMediaWriteCommand>;
    let registries: Model<PolicyMediaAssetRegistry>;
    // Another client, for a step's own interleaved writes: its commands stay
    // out of the step's command log, and its row changes stay in the effects.
    let sideConnection: Connection;
    let warmFence: PolicyIntegrityFenceService;
    const mediaCalls: unknown[] = [];

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/policy-media-cleanup'),
      {
        effects: {
          logs: everyLogLine(),
          cleanups: redacted(
            stableChanges(
              changedRowsIn(conn, CLEANUPS, { omitInsertedId: true }),
            ),
          ),
          states: changedRowsIn(conn, STATES),
          registry: redacted(
            changedRowsIn(conn, 'policy_media_asset_registry'),
          ),
          lifecycleCommands: changedRowsIn(conn, 'policy_lifecycle_commands'),
          mediaWriteCommands: changedRowsIn(
            conn,
            'policy_media_write_commands',
          ),
          commands: redacted(labelledCommandIds(cleanupCommandLog(conn))),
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

    function makeService(
      options: {
        cleanupModel?: Model<PolicyMediaCleanup>;
        lifecycleModel?: Model<PolicyLifecycleCommand>;
        writeCommandModel?: Model<PolicyMediaWriteCommand>;
        fence?: PolicyIntegrityFenceService;
        /** Runs inside the strict media delete, after it is recorded. */
        duringMediaDelete?: () => Promise<void>;
        /** The strict media delete throws this. */
        mediaFailure?: Error;
        /** Runs once, after the first owner proof the port answers. */
        afterOwnerProof?: () => Promise<void>;
      } = {},
    ): PolicyMediaCleanupService {
      const registryAdapter = new MongoPolicyMediaAssetRegistryAdapter(
        registries,
        categories,
        offers,
        brands,
      );
      const media = {
        deleteCommandOwnedStrict: async (asset: unknown, folder: unknown) => {
          mediaCalls.push({ asset, folder });
          if (options.duringMediaDelete) await options.duringMediaDelete();
          if (options.mediaFailure) throw options.mediaFailure;
        },
      };
      const cleanupModel = options.cleanupModel ?? cleanups;
      const lifecycleModel = options.lifecycleModel ?? lifecycles;
      const writeCommandModel = options.writeCommandModel ?? writeCommands;
      const adapter = new MongoPolicyMediaCleanupAdapter(
        cleanupModel,
        lifecycleModel,
        writeCommandModel,
      );
      return new PolicyMediaCleanupService(
        media as never,
        new PolicyMediaAssetRegistryService(registryAdapter, registryAdapter),
        options.fence ?? warmFence,
        options.afterOwnerProof
          ? afterFirstOwnerProof(adapter, options.afterOwnerProof)
          : adapter,
        adapter,
      );
    }

    /**
     * The port as it is, except that `hook` runs once after the first
     * lifecycle owner proof answers: a seam between the worker's read and its
     * claim, the same on the service before and after #6462 Part 5.
     */
    function afterFirstOwnerProof(
      port: MongoPolicyMediaCleanupAdapter,
      hook: () => Promise<void>,
    ): MongoPolicyMediaCleanupAdapter {
      let fired = false;
      return new Proxy(port, {
        get(target, property) {
          const value = Reflect.get(target, property, target) as unknown;
          if (typeof value !== 'function') return value;
          if (property !== 'lifecycleCommandOwns') return value.bind(target);
          return async (...args: unknown[]) => {
            const answer = await (
              value as (...input: unknown[]) => Promise<unknown>
            ).apply(target, args);
            if (!fired) {
              fired = true;
              await hook();
            }
            return answer;
          };
        },
      });
    }

    async function inCallerTransaction<T>(
      work: (session: ClientSession) => Promise<T>,
    ): Promise<T> {
      const session = await connection.startSession();
      try {
        let result: T | undefined;
        await session.withTransaction(async () => {
          result = await work(session);
        });
        return result as T;
      } finally {
        await session.endSession();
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

    async function seed(rows: {
      cleanups?: Array<Record<string, unknown>>;
      lifecycles?: Array<Record<string, unknown>>;
      writeCommands?: Array<Record<string, unknown>>;
      registries?: Array<Record<string, unknown>>;
      /** Rows that still reference a media URL, for the registry's counts. */
      referencing?: {
        categories?: Array<Record<string, unknown>>;
        offers?: Array<Record<string, unknown>>;
        brands?: Array<Record<string, unknown>>;
      };
    }): Promise<void> {
      mediaCalls.length = 0;
      await Promise.all([
        cleanups.collection.deleteMany({}),
        lifecycles.collection.deleteMany({}),
        writeCommands.collection.deleteMany({}),
        registries.collection.deleteMany({}),
        categories.collection.deleteMany({}),
        offers.collection.deleteMany({}),
        brands.collection.deleteMany({}),
      ]);
      await resetMarker();
      for (const row of rows.referencing?.categories ?? []) {
        await categories.collection.insertOne(row);
      }
      for (const row of rows.referencing?.offers ?? []) {
        await offers.collection.insertOne(row);
      }
      for (const row of rows.referencing?.brands ?? []) {
        await brands.collection.insertOne(row);
      }
      for (const row of rows.cleanups ?? []) {
        // An override of `undefined` means the field is absent, not null.
        const stored = Object.fromEntries(
          Object.entries(row).filter(([, value]) => value !== undefined),
        );
        await cleanups.collection.insertOne(stored);
      }
      for (const row of rows.lifecycles ?? []) {
        await lifecycles.collection.insertOne(row);
      }
      for (const row of rows.writeCommands ?? []) {
        await writeCommands.collection.insertOne(row);
      }
      for (const row of rows.registries ?? []) {
        await registries.collection.insertOne(row);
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
      await createFailingView(connection, CLEANUPS, CLEANUPS_FAILING);
      failingCleanups = connection.model(
        'PolicyMediaCleanupFailing',
        PolicyMediaCleanupSchema,
        CLEANUPS_FAILING,
      );
      await createFailingView(connection, LIFECYCLES, LIFECYCLES_FAILING);
      failingLifecycles = connection.model(
        'PolicyLifecycleCommandFailing',
        PolicyLifecycleCommandSchema,
        LIFECYCLES_FAILING,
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

    const journal = (method: string, extra: Record<string, unknown> = {}) => ({
      service: 'PolicyMediaCleanupService',
      method,
      ...extra,
    });

    const ownedInput = {
      owner_type: 'category' as const,
      owner_id: CATEGORY_ID,
      request_key: '  aggregate-cleanup-a  ',
      payload_hash: 'b'.repeat(64),
      attempt_token: 'aggregate-cleanup-attempt-a',
      reason: 'replaced-after-commit' as const,
      assets: [ASSET_B, ASSET_A],
    };

    it('records the command-owned journal in a caller session, and its replay', async () => {
      await replay(
        '01-journal-command-owned-in-caller-session',
        journal('journalCommandOwnedAssets', {
          session: 'caller transaction',
          assets: 2,
        }),
        () =>
          settled(() =>
            inCallerTransaction((session) =>
              makeService().journalCommandOwnedAssets(ownedInput, session),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '02-journal-command-owned-replay-returns-stored-rows',
        journal('journalCommandOwnedAssets', {
          session: 'caller transaction',
          replay: true,
        }),
        () =>
          settled(() =>
            inCallerTransaction((session) =>
              makeService().journalCommandOwnedAssets(
                {
                  ...ownedInput,
                  owner_type: 'offer',
                  owner_id: OFFER_ID,
                },
                session,
              ),
            ),
          ),
      );
    });

    it('records the legacy replacement journal and the uncertain-upload journal', async () => {
      await replay(
        '03-journal-legacy-replacements-in-caller-session',
        journal('journalLegacyReplacements', { session: 'caller transaction' }),
        () =>
          settled(() =>
            inCallerTransaction((session) =>
              makeService().journalLegacyReplacements(
                {
                  owner_type: 'offer',
                  owner_id: OFFER_ID,
                  request_key: 'offer-cleanup-o',
                  attempt_token: 'offer-cleanup-attempt-o',
                  reason: 'offer-replaced',
                  references: [
                    `  ${LEGACY_URL}  `,
                    ASSET_OFFER,
                    LEGACY_URL,
                    '',
                    42,
                    null,
                    { url: 'https://legacy.example/not-owned.png' },
                    'https://legacy.example/another.png',
                  ],
                },
                session,
              ),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '04-journal-uncertain-uploads-without-a-session',
        journal('journalUncertainUploads'),
        () =>
          settled(() =>
            makeService().journalUncertainUploads({
              owner_type: 'brand',
              owner_id: BRAND_ID,
              request_key: 'brand-upload-u',
              attempt_token: 'brand-upload-attempt-u',
              references: ['https://media.example/brands/uncertain.png'],
            }),
          ),
        () => seed({}),
      );
    });

    it('records refused journals: an invalid asset, an object key, and a broken store', async () => {
      await replay(
        '05-journal-invalid-command-owned-asset-aborts-the-caller',
        journal('journalCommandOwnedAssets', { asset: 'invalid sha256' }),
        () =>
          settled(() =>
            inCallerTransaction((session) =>
              makeService().journalCommandOwnedAssets(
                {
                  ...ownedInput,
                  assets: [ASSET_A, { ...ASSET_B, sha256: 'not-a-hash' }],
                },
                session,
              ),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '06-journal-object-request-key-is-refused',
        journal('journalCommandOwnedAssets', { request_key: 'object' }),
        () =>
          settled(() =>
            inCallerTransaction((session) =>
              makeService().journalCommandOwnedAssets(
                {
                  ...ownedInput,
                  request_key: { $ne: null } as unknown as string,
                },
                session,
              ),
            ),
          ),
        () => seed({}),
      );
      await replay(
        '07-journal-store-failure',
        journal('journalUncertainUploads', { store: 'failing view' }),
        () =>
          settled(() =>
            makeService({
              cleanupModel: failingCleanups,
            }).journalUncertainUploads({
              owner_type: 'offer',
              owner_id: OFFER_ID,
              request_key: 'offer-upload-f',
              attempt_token: 'offer-upload-attempt-f',
              references: ['https://media.example/brands/failing.png'],
            }),
          ),
        () => seed({}),
      );
    });

    it('records one request: quarantines, a release, and the rows it must not read', async () => {
      const legacy = legacyAssetFor(LEGACY_URL);
      await replay(
        '10-process-request-quarantines-and-releases',
        journal('processRequest', { request_key: 'cleanup-request-r' }),
        () =>
          settled(() => makeService().processRequest(' cleanup-request-r ')),
        () =>
          seed({
            cleanups: [
              cleanupRow(fixed(101), {
                reason: 'offer-replaced',
                owner_type: 'offer',
                owner_id: OFFER_ID,
                category_id: undefined,
                asset: legacy,
              }),
              cleanupRow(fixed(102), {
                reason: 'content-delete',
                asset: {
                  provider: 'r2',
                  ownership: 'command-owned',
                  object_key: 'categories/invalid/object.png',
                },
              }),
              cleanupRow(fixed(103), { attempts: 2, worker_token: 'stale' }),
              cleanupRow(fixed(104), {
                status: 'deleted',
                attempt_token: 'cleanup-attempt-deleted',
              }),
              cleanupRow(fixed(105), {
                reconciliation_required: true,
                attempt_token: 'cleanup-attempt-held',
              }),
              cleanupRow(fixed(106), {
                reason: 'ambiguous-upload',
                asset: legacy,
              }),
              cleanupRow(fixed(107), {
                request_key: 'cleanup-request-other',
                asset: legacy,
              }),
            ],
          }),
      );
    });

    it('records the owner proofs: a lifecycle command, an abandoned one, a media write command, and none', async () => {
      await replay(
        '11-process-request-owner-proven-by-committed-lifecycle',
        journal('processRequest', { owner: 'committed lifecycle command' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(111))],
            lifecycles: [lifecycleCommand(fixed(112), ASSET_A, 'committed')],
          }),
      );
      await replay(
        '12-process-request-precommit-owner-proven-by-compensating-lifecycle',
        journal('processRequest', { owner: 'compensating lifecycle command' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(121), { reason: 'precommit-failure' })],
            lifecycles: [lifecycleCommand(fixed(122), ASSET_A, 'compensating')],
          }),
      );
      await replay(
        '13-process-request-precommit-owner-proven-by-failed-media-write',
        journal('processRequest', { owner: 'failed media write command' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [
              cleanupRow(fixed(131), {
                reason: 'precommit-failure',
                owner_type: 'offer',
                owner_id: OFFER_ID,
                category_id: undefined,
                asset: ASSET_OFFER,
              }),
            ],
            lifecycles: [
              lifecycleCommand(fixed(132), ASSET_OFFER, 'processing'),
            ],
            writeCommands: [
              mediaWriteCommand(fixed(133), ASSET_OFFER, 'failed'),
            ],
          }),
      );
      await replay(
        '14-process-request-precommit-not-proven-by-a-committed-owner',
        journal('processRequest', { owner: 'committed commands only' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(141), { reason: 'precommit-failure' })],
            lifecycles: [lifecycleCommand(fixed(142), ASSET_A, 'committed')],
            writeCommands: [
              mediaWriteCommand(fixed(143), ASSET_A, 'committed'),
            ],
          }),
      );
    });

    it('records a full delete after the owner proof', async () => {
      await replay(
        '15-process-request-deletes-a-proven-tracked-asset',
        journal('processRequest', { registry: 'active, unreferenced' }),
        async () => {
          const result = await settled(() =>
            makeService().processRequest('cleanup-request-r'),
          );
          return { result, media: mediaCalls.splice(0) };
        },
        () =>
          seed({
            cleanups: [cleanupRow(fixed(151))],
            lifecycles: [lifecycleCommand(fixed(152), ASSET_A, 'committed')],
            registries: [registryRow(fixed(153), ASSET_A)],
          }),
      );
    });

    it('records the lost quarantine and release fences', async () => {
      await replay(
        '16-process-request-quarantine-fence-lost',
        journal('processRequest', { fence: 'payload_hash stored as a number' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [
              cleanupRow(fixed(161), {
                payload_hash: 6462,
                asset: legacyAssetFor(LEGACY_URL),
              }),
            ],
          }),
      );
      await replay(
        '17-process-request-release-fence-lost',
        journal('processRequest', { fence: 'payload_hash stored as a number' }),
        () => settled(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(171), { payload_hash: 6462 })],
          }),
      );
    });

    it('records refused reads: a blank key, a missing marker, and a broken store', async () => {
      await replay(
        '18-process-request-blank-key',
        journal('processRequest', { request_key: 'blank' }),
        () => settled(() => makeService().processRequest('   ')),
        () => seed({ cleanups: [cleanupRow(fixed(181))] }),
      );
      await replay(
        '19-process-request-marker-absent',
        journal('processRequest', { marker: 'absent' }),
        () =>
          settled(() =>
            makeService({ fence: makeFence() }).processRequest(
              'cleanup-request-r',
            ),
          ),
        async () => {
          await seed({ cleanups: [cleanupRow(fixed(191))] });
          await states.collection.deleteMany({});
        },
      );
      await replay(
        '20-process-request-store-failure',
        journal('processRequest', { store: 'failing view' }),
        () =>
          settled(() =>
            makeService({ cleanupModel: failingCleanups }).processRequest(
              'cleanup-request-r',
            ),
          ),
        () => seed({ cleanups: [cleanupRow(fixed(201))] }),
      );
    });

    it('records the retry batch: its limit, the clamps, and a broken store', async () => {
      const legacy = legacyAssetFor(LEGACY_URL);
      const batch = () => [
        cleanupRow(fixed(211), { asset: legacy, reason: 'offer-replaced' }),
        cleanupRow(fixed(212), { status: 'deleted', asset: legacy }),
        cleanupRow(fixed(213), {
          asset: legacy,
          request_key: 'cleanup-request-s',
          reason: 'legacy-category-replaced',
        }),
        cleanupRow(fixed(214), {
          reconciliation_required: true,
          asset: legacy,
          attempt_token: 'cleanup-attempt-held',
        }),
        cleanupRow(fixed(215), { reason: 'ambiguous-upload', asset: legacy }),
        cleanupRow(fixed(216), {
          asset: legacy,
          request_key: 'cleanup-request-t',
          reason: 'category-purge',
        }),
      ];
      await replay(
        '21-retry-pending-limit-two-of-three',
        journal('retryPendingLegacyReplacements', { limit: 2 }),
        () => settled(() => makeService().retryPendingLegacyReplacements(2)),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '22-retry-pending-limit-zero-reads-one',
        journal('retryPendingLegacyReplacements', { limit: 0 }),
        () => settled(() => makeService().retryPendingLegacyReplacements(0)),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '23-retry-pending-limit-over-the-cap-reads-one-hundred',
        journal('retryPendingLegacyReplacements', { limit: 500 }),
        () => settled(() => makeService().retryPendingLegacyReplacements(500)),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '24-retry-pending-default-limit',
        journal('retryPendingLegacyReplacements', { limit: 'default' }),
        () => settled(() => makeService().retryPendingLegacyReplacements()),
        () => seed({ cleanups: batch() }),
      );
      await replay(
        '25-retry-pending-store-failure',
        journal('retryPendingLegacyReplacements', { store: 'failing view' }),
        () =>
          settled(() =>
            makeService({
              cleanupModel: failingCleanups,
            }).retryPendingLegacyReplacements(2),
          ),
        () => seed({ cleanups: batch() }),
      );
    });

    // #6462 Part 5: the compensation of a media write command, the
    // compensation of a policy lifecycle command, and the worker's claim,
    // finish and failure transactions, recorded before they move.

    /** The step's answer, and every strict media delete it asked for. */
    async function withMedia(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return { result, media: mediaCalls.splice(0) };
    }

    const sideRows = (name: string) => sideConnection.collection(name);

    it('records the compensation of a media write command', async () => {
      const compensate = journal('compensateMediaWriteCommand');
      await replay(
        '30-compensate-media-write-deletes-and-fails-the-command',
        { ...compensate, registry: 'active, unreferenced' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(301), [ASSET_W])],
            registries: [registryRow(fixed(302), ASSET_W)],
          }),
      );
      await replay(
        '31-compensate-media-write-ownership-lost',
        { ...compensate, compensation_token: 'held by another worker' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [
              compensatingMediaWrite(fixed(311), [ASSET_W], {
                compensation_token: 'compensation-other',
              }),
            ],
            registries: [registryRow(fixed(312), ASSET_W)],
          }),
      );
      await replay(
        '32-compensate-media-write-untracked-cleanup-keeps-the-command',
        { ...compensate, registry: 'none' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(321), [ASSET_W])],
          }),
      );
      await replay(
        '33-compensate-media-write-fail-mark-fence-lost',
        {
          ...compensate,
          hook: 'another worker takes the compensation during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await sideRows(WRITE_COMMANDS).updateOne(
                  { _id: oid(331) },
                  { $set: { compensation_token: 'compensation-taken' } },
                );
              },
            }).compensateMediaWriteCommand(ASSET_W.owner_key, 'compensation-w'),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(331), [ASSET_W])],
            registries: [registryRow(fixed(332), ASSET_W)],
          }),
      );
      await replay(
        '34-compensate-media-write-invalid-planned-asset-is-refused',
        { ...compensate, planned_asset: 'invalid sha256' },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [
              compensatingMediaWrite(fixed(341), [
                ASSET_W,
                { ...ASSET_W, object_key: 'brand-banners/x.png', sha256: 'x' },
              ]),
            ],
            registries: [registryRow(fixed(342), ASSET_W)],
          }),
      );
      await replay(
        '35-compensate-media-write-without-planned-assets',
        { ...compensate, planned_assets: 0 },
        () =>
          withMedia(() =>
            makeService().compensateMediaWriteCommand(
              ASSET_W.owner_key,
              'compensation-w',
            ),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(351), [])],
          }),
      );
      await replay(
        '36-compensate-media-write-store-failure',
        { ...compensate, store: 'failing view' },
        () =>
          withMedia(() =>
            makeService({
              writeCommandModel: failingWriteCommands,
            }).compensateMediaWriteCommand(ASSET_W.owner_key, 'compensation-w'),
          ),
        () =>
          seed({
            writeCommands: [compensatingMediaWrite(fixed(361), [ASSET_W])],
          }),
      );
    });

    it('records the compensation of a policy lifecycle command', async () => {
      const compensate = journal('compensateLifecycleCommand');
      await replay(
        '40-compensate-lifecycle-deletes-and-fails-the-command',
        { ...compensate, registry: 'active, unreferenced' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [compensatingLifecycle(fixed(401))],
            registries: [registryRow(fixed(402), ASSET_L)],
          }),
      );
      await replay(
        '41-compensate-lifecycle-ownership-lost',
        { ...compensate, status: 'failed' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(411), { status: 'failed' }),
            ],
            registries: [registryRow(fixed(412), ASSET_L)],
          }),
      );
      await replay(
        '42-compensate-lifecycle-without-a-planned-asset',
        { ...compensate, planned_asset: 'none', upload_state: 'none' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(421), {
                planned_asset: undefined,
                upload_state: undefined,
              }),
            ].map((row) =>
              Object.fromEntries(
                Object.entries(row).filter(([, value]) => value !== undefined),
              ),
            ),
          }),
      );
      await replay(
        '43-compensate-lifecycle-invalid-planned-asset-is-refused',
        {
          ...compensate,
          planned_asset: 'invalid sha256',
          upload_state: 'none',
        },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(431), {
                planned_asset: { ...ASSET_L, sha256: 'not-a-hash' },
              }),
            ].map((row) => {
              const stored = { ...row };
              delete stored.upload_state;
              return stored;
            }),
          }),
      );
      await replay(
        '44-compensate-lifecycle-upload-state-without-an-asset-is-refused',
        { ...compensate, planned_asset: 'none', upload_state: 'planned' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [
              compensatingLifecycle(fixed(441), { upload_state: 'planned' }),
            ].map((row) => {
              const stored = { ...row };
              delete stored.planned_asset;
              return stored;
            }),
          }),
      );
      await replay(
        '45-compensate-lifecycle-referenced-cleanup-keeps-the-command',
        { ...compensate, registry: 'active, referenced 3 times' },
        () =>
          withMedia(() =>
            makeService().compensateLifecycleCommand(
              ASSET_L.owner_key,
              'compensation-l',
            ),
          ),
        () =>
          seed({
            lifecycles: [compensatingLifecycle(fixed(451))],
            registries: [registryRow(fixed(452), ASSET_L)],
            referencing: {
              categories: [{ _id: fixed(453), image: ASSET_L.url }],
              offers: [{ _id: fixed(454), banner_mobile: ASSET_L.url }],
              brands: [{ _id: fixed(455), logo_asset: { url: ASSET_L.url } }],
            },
          }),
      );
      await replay(
        '46-compensate-lifecycle-store-failure',
        { ...compensate, store: 'failing view' },
        () =>
          withMedia(() =>
            makeService({
              lifecycleModel: failingLifecycles,
            }).compensateLifecycleCommand(ASSET_L.owner_key, 'compensation-l'),
          ),
        () => seed({ lifecycles: [compensatingLifecycle(fixed(461))] }),
      );
    });

    it("records the worker's claim when the registry refuses it, or the row is gone", async () => {
      const claim = journal('processRequest', {
        request_key: 'cleanup-request-r',
      });
      await replay(
        '50-process-request-untracked-media-holds-the-row',
        { ...claim, registry: 'none' },
        () =>
          withMedia(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(501), { worker_token: 'stale' })],
            lifecycles: [lifecycleCommand(fixed(502), ASSET_A, 'committed')],
          }),
      );
      await replay(
        '51-process-request-referenced-media-counts-the-references',
        { ...claim, registry: 'active, referenced 3 times' },
        () =>
          withMedia(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(511))],
            lifecycles: [lifecycleCommand(fixed(512), ASSET_A, 'committed')],
            registries: [registryRow(fixed(513), ASSET_A)],
            referencing: {
              categories: [
                { _id: fixed(514), banner_asset: { url: ASSET_A.url } },
              ],
              offers: [{ _id: fixed(515), logo: ASSET_A.url }],
              brands: [{ _id: fixed(516), logo_circle: ASSET_A.url }],
            },
          }),
      );
      await replay(
        '52-process-request-busy-registry-changes-no-row',
        { ...claim, registry: 'deleting, lease held' },
        () =>
          withMedia(() => makeService().processRequest('cleanup-request-r')),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(521))],
            lifecycles: [lifecycleCommand(fixed(522), ASSET_A, 'committed')],
            registries: [
              {
                ...registryRow(fixed(523), ASSET_A),
                state: 'deleting',
                delete_token: 'another-worker',
                delete_lease_expires_at: new Date('2026-11-15T05:00:30.000Z'),
                deleting_at: RECORDED_AT,
              },
            ],
          }),
      );
      await replay(
        '53-process-request-row-no-longer-pending-at-the-claim',
        { ...claim, hook: 'the row is deleted after the owner proof' },
        () =>
          withMedia(() =>
            makeService({
              afterOwnerProof: async () => {
                await sideRows(CLEANUPS).updateOne(
                  { _id: oid(531) },
                  { $set: { status: 'deleted' } },
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(531))],
            lifecycles: [lifecycleCommand(fixed(532), ASSET_A, 'committed')],
            registries: [registryRow(fixed(533), ASSET_A)],
          }),
      );
    });

    it('records a failed delete and the lost finish and failure fences', async () => {
      const finish = journal('processRequest', {
        request_key: 'cleanup-request-r',
        registry: 'active, unreferenced',
      });
      await replay(
        '54-process-request-delete-fails-and-releases-both-fences',
        { ...finish, media: 'the strict delete throws' },
        () =>
          withMedia(() =>
            makeService({
              mediaFailure: new Error('R2 refused the delete'),
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(541))],
            lifecycles: [lifecycleCommand(fixed(542), ASSET_A, 'committed')],
            registries: [registryRow(fixed(543), ASSET_A)],
          }),
      );
      await replay(
        '55-process-request-registry-finish-and-failure-fences-lost',
        {
          ...finish,
          hook: 'another worker takes the registry row during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await sideRows('policy_media_asset_registry').updateOne(
                  { _id: oid(553) },
                  { $set: { delete_token: 'another-worker' } },
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(551))],
            lifecycles: [lifecycleCommand(fixed(552), ASSET_A, 'committed')],
            registries: [registryRow(fixed(553), ASSET_A)],
          }),
      );
      await replay(
        '56-process-request-cleanup-finish-and-failure-fences-lost',
        {
          ...finish,
          hook: 'another worker takes the cleanup row during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await sideRows(CLEANUPS).updateOne(
                  { _id: oid(561) },
                  { $set: { worker_token: 'another-worker' } },
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(561))],
            lifecycles: [lifecycleCommand(fixed(562), ASSET_A, 'committed')],
            registries: [registryRow(fixed(563), ASSET_A)],
          }),
      );
      await replay(
        '57-process-request-marker-leaves-ready-before-the-finish',
        {
          ...finish,
          hook: 'the integrity marker leaves ready during the delete',
        },
        () =>
          withMedia(() =>
            makeService({
              duringMediaDelete: async () => {
                await sideRows(STATES).updateOne(
                  { _id: STATE_ID },
                  { $set: { status: 'migrating' } },
                );
              },
            }).processRequest('cleanup-request-r'),
          ),
        () =>
          seed({
            cleanups: [cleanupRow(fixed(571))],
            lifecycles: [lifecycleCommand(fixed(572), ASSET_A, 'committed')],
            registries: [registryRow(fixed(573), ASSET_A)],
          }),
      );
    });
  },
);
