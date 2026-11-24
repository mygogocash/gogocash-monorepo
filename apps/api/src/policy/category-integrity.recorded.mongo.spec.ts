import path from 'node:path';
import { inspect } from 'node:util';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import {
  MongoTransactionAdapter,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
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

import { MongoCategoryIntegrityAdapter } from './category-integrity.mongo.adapter';
import { CategoryIntegrityService } from './category-integrity.service';
import { MongoPolicyIntegrityFenceAdapter } from './policy-integrity-fence.mongo.adapter';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  PolicyIntegrityFenceService,
} from './policy-integrity-fence.service';
import { MongoPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.mongo.adapter';
import {
  PolicyMediaAssetRegistryService,
  policyMediaUrlHash,
} from './policy-media-asset-registry.service';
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
 * #6462 Part 8. What `CategoryIntegrityService` returns, logs and writes in
 * the five methods Part 8 moves behind `CategoryIntegrityPort` and
 * `TransactionPort.run`, recorded on the service before the move:
 *   - `withNormalWrite`: the activation latch absent, not ready, at an old
 *     version, ready (a forced readiness check, then the enforced branch),
 *     and a ready row under another key;
 *   - `referenceCounts`: direct and normalized offer references, a legacy
 *     category with no normalized name, a missing category with and without
 *     retained aliases, a normalized name given by the caller, and a call
 *     inside the caller's own transaction;
 *   - `createLegacyCategory`: refused names, the legacy create before
 *     activation (its duplicate and a refused write), and the enforced create
 *     (`createCategoryWithIntegrity`): a taken or reserved name, a raw
 *     duplicate on a legacy name, each write refused, and a write conflict;
 *   - `updateLegacyCategoryMetadata`: refused input, not ready, a missing or
 *     retired category, every rename guard, renames, media replacements and
 *     their cleanup journal, the registry touch, the cleanup after commit,
 *     awkward rows, each write refused, a raw duplicate, and a write
 *     conflict.
 * The route recordings (#6635) answer HTTP and keep no driver commands, and
 * the admin routes that reach these methods are not recorded, so this spec
 * pins the commands. No existing recording changes.
 *
 * Each command keeps its session: `no transaction`, `starts a transaction`
 * or `in the transaction`, and the commit or abort that ends it. `lsid`,
 * `txnNumber` and `$db` are dropped, and an insert drops its `_id`. A
 * `distinct` keeps its key and query. The readiness probe's `hello` is kept
 * and driver heartbeats are not; the parallel index listing is sorted by
 * collection. Random request keys read `<random uuid>`. A server-made or
 * service-made id reads `generated-<n>`, numbered within each step; a seeded
 * one keeps its hex. A step's own interleaved write and every validator go
 * through a second client, so they stay out of the command log. Row effects
 * sort each row's keys.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const CATEGORIES = 'categories';
const OFFERS = 'offers';
const SOURCES = 'policy_category_sources';
const STATES = 'policy_integrity_states';
const REGISTRY = 'policy_media_asset_registry';
const CLEANUPS = 'policy_media_cleanup';
const LOGGED_COLLECTIONS = new Set([
  CATEGORIES,
  OFFERS,
  SOURCES,
  STATES,
  REGISTRY,
  CLEANUPS,
  'policy_lifecycle_commands',
  'policy_media_write_commands',
  'policies',
  'brands',
]);

const FIXED_IDS = new Set<string>();

function fixed(serial: number): Types.ObjectId {
  const id = new Types.ObjectId(
    `6462800000000000000${String(serial).padStart(5, '0')}`,
  );
  FIXED_IDS.add(id.toHexString());
  return id;
}

const STATE_ID = fixed(1);
const TRAVEL_ID = fixed(11);
const LEGACY_NAME_ID = fixed(12);
const OTHER_ID = fixed(17);
const FOOD_ID = fixed(31);
const RETIRED_ID = fixed(32);
const GONE_ID = fixed(34);
const GONE_TWO_ID = fixed(36);
const GADGETS_ID = fixed(41);
const NO_REVISION_ID = fixed(42);
const TEXT_REVISION_ID = fixed(43);
const NO_LIFECYCLE_ID = fixed(44);
const MISSING_ID = fixed(99);

const UUID_ANYWHERE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

/** This run's database: a stored store error message names it. */
const DATABASE = `recorded_category_integrity_${process.pid}_${Date.now()}`;

/** Random keys read `<random uuid>`, and this run's database `<database>`. */
function redactUuids(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(UUID_ANYWHERE, '<random uuid>')
      .split(DATABASE)
      .join('<database>');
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

/**
 * The value as the caller would serialize it (a document and its plain row
 * read the same), with a made id as `generated-<n>`.
 */
function labelledJson(value: unknown): unknown {
  if (value === undefined) return value;
  const relabel = (inner: unknown): unknown => {
    if (typeof inner === 'string') {
      return /^[0-9a-f]{24}$/.test(inner) && !FIXED_IDS.has(inner)
        ? labelFor(inner)
        : inner;
    }
    if (Array.isArray(inner)) return inner.map(relabel);
    if (inner && typeof inner === 'object') {
      return Object.fromEntries(
        Object.entries(inner).map(([key, item]) => [key, relabel(item)]),
      );
    }
    return inner;
  };
  return relabel(JSON.parse(JSON.stringify(value)));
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
  const coded = error as { code?: unknown; keyPattern?: unknown } | null;
  if (typeof coded?.code === 'number') {
    // A store error: its message can name this run's random database.
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      code: coded.code,
      ...(coded.keyPattern ? { keyPattern: coded.keyPattern } : {}),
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
    return { ok: true, value: labelledJson(await run()) };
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
 * content: the server orders an upserted row's fields as it likes.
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

/** A value as a command summary prints it (`{ $oid }`, `{ $date }`). */
function plainValue(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plainValue);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plainValue(inner);
    }
    return out;
  }
  return value;
}

/**
 * The command as the driver puts it on the wire. The monitoring event holds
 * the objects Mongoose built; BSON keeps what is sent, and an `undefined`
 * value becomes `null` as the driver serializes it.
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

/** Each run of parallel index listings, sorted by collection. */
function sortedIndexListings(
  rows: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  let run: Array<Record<string, unknown>> = [];
  const flush = () => {
    out.push(
      ...run.sort((a, b) =>
        String(a.collection).localeCompare(String(b.collection)),
      ),
    );
    run = [];
  };
  for (const row of rows) {
    if (row.op === 'listIndexes') {
      run.push(row);
      continue;
    }
    flush();
    out.push(row);
  }
  flush();
  return out;
}

/**
 * The step's commands on the logged collections, each with its session, plus
 * the readiness probe and the commit or abort of every transaction.
 */
function commandLog(connection: () => Connection): EffectSource {
  const seen: Array<Record<string, unknown>> = [];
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
        const command = event.command;
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        if (event.commandName === 'hello') {
          if (
            command.maxAwaitTimeMS !== undefined ||
            command.topologyVersion !== undefined
          ) {
            return;
          }
          seen.push({ op: 'hello' });
          return;
        }
        if (event.commandName === 'listIndexes') {
          seen.push({ op: 'listIndexes', collection: command.listIndexes });
          return;
        }
        const wire = onTheWire(command);
        const rows =
          event.commandName === 'distinct'
            ? [
                {
                  op: 'distinct',
                  collection: wire.distinct,
                  key: wire.key,
                  query: plainValue(wire.query ?? null),
                },
              ]
            : summarizeMongoCommand(event.commandName, wire);
        for (const row of rows) {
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
            seen.push({ ...summary, session: sessionOf(command) });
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
      return sortedIndexListings(seen.splice(0));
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

type Row = Record<string, unknown>;

/** The row without one field, so the store keeps no key for it. */
function withoutField(row: Row, field: string): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => key !== field),
  );
}

function category(id: Types.ObjectId, fields: Row): Row {
  return {
    _id: id,
    lifecycle_status: 'active',
    revision: 1,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

function source(
  serial: number,
  categoryId: Types.ObjectId,
  sourceName: 'policy-admin' | 'involve' | 'legacy',
  sourceKey: string,
  fields: Row = {},
): Row {
  return {
    _id: fixed(serial),
    category_id: categoryId,
    source: sourceName,
    source_key: sourceKey,
    request_key: `seeded-source-${serial}`,
    active: true,
    tombstoned: false,
    revision: 1,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

function offer(serial: number, fields: Row): Row {
  return {
    _id: fixed(serial),
    source: 'recorded',
    offer_id: `recorded-offer-${serial}`,
    name: `Recorded offer ${serial}`,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

const OLD_ICON = 'https://media.example/categories/old-icon.png';
const OLD_BANNER = 'https://media.example/categories/old-banner.png';
const NEW_ICON = 'https://media.example/categories/new-icon.png';
const NEW_BANNER = 'https://media.example/categories/new-banner.png';

/** A valid command-owned object, as a committed media write stores it. */
function ownedAsset(name: string): Row {
  const sha = 'a'.repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `category-update:${TRAVEL_ID.toHexString()}:recorded:image`,
    owner_attempt_token: 'recorded-attempt',
    url: `https://media.example/categories/${name}`,
    bucket: 'media',
    object_key: `categories/category-update/${sha}.png`,
    sha256: sha,
    original_name: name,
    content_type: 'image/png',
  };
}

function registryRow(
  serial: number,
  url: string,
  state: 'active' | 'deleting',
): Row {
  const sha = 'b'.repeat(64);
  return {
    _id: fixed(serial),
    url_hash: policyMediaUrlHash(url),
    url,
    state,
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `recorded-owner-${serial}`,
    owner_attempt_token: `recorded-attempt-${serial}`,
    bucket: 'media',
    object_key: `categories/recorded/${serial}/${sha}.png`,
    sha256: sha,
    original_name: `registry-${serial}.png`,
    ...(state === 'deleting'
      ? {
          delete_token: 'recorded-delete-token',
          delete_lease_expires_at: new Date(RECORDED_AT.getTime() + 60_000),
          deleting_at: RECORDED_AT,
        }
      : {}),
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
  };
}

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
  image: OLD_ICON,
  banner: OLD_BANNER,
});

/** The rows every rename guard reads. */
function renameGuardRows(): { categories: Row[]; sources: Row[] } {
  return {
    categories: [
      TRAVEL,
      category(FOOD_ID, { name: 'Food', name_normalized: 'food' }),
      category(RETIRED_ID, {
        name: 'Retired',
        name_normalized: 'retired',
        lifecycle_status: 'retired',
        revision: 2,
      }),
    ],
    sources: [
      source(13, TRAVEL_ID, 'legacy', 'travel deals'),
      source(33, GONE_ID, 'legacy', 'old deals', {
        active: false,
        tombstoned: true,
      }),
      source(35, GONE_TWO_ID, 'policy-admin', 'paused', { active: false }),
      source(37, FOOD_ID, 'involve', 'snacks'),
      source(38, TRAVEL_ID, 'legacy', 'holidays'),
    ],
  };
}

/** The rows the reference counts read. */
function referenceRows(): {
  categories: Row[];
  sources: Row[];
  offers: Row[];
} {
  return {
    categories: [
      TRAVEL,
      category(LEGACY_NAME_ID, { name: '  Old   Name ' }),
      category(OTHER_ID, { name: 'Groceries', name_normalized: 'groceries' }),
    ],
    sources: [
      source(13, TRAVEL_ID, 'legacy', 'travel deals'),
      source(14, TRAVEL_ID, 'policy-admin', 'Trips  Abroad'),
      source(15, TRAVEL_ID, 'involve', 'travel deals'),
      source(16, OTHER_ID, 'legacy', 'groceries'),
      source(18, MISSING_ID, 'legacy', 'Lost   Alias'),
    ],
    offers: [
      offer(21, { policy_category_id: TRAVEL_ID.toHexString() }),
      offer(22, { categories_normalized: ['travel deals'] }),
      offer(23, {
        policy_category_id: TRAVEL_ID.toHexString(),
        categories_normalized: ['trips abroad'],
      }),
      offer(24, { categories_normalized: ['trips abroad'] }),
      offer(25, { policy_category_id: TRAVEL_ID }),
      offer(26, { policy_category_id: OTHER_ID.toHexString() }),
      offer(27, { categories_normalized: ['groceries'] }),
      offer(28, { categories_normalized: 'travel deals' }),
      offer(29, { categories_normalized: ['old name'] }),
      offer(30, { categories_normalized: ['lost alias'] }),
    ],
  };
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'category integrity, recorded service output (#6462 Part 8)',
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

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/category-integrity'),
      {
        effects: {
          logs: redacted(everyLogLine()),
          categories: redacted(
            labelledIds(stableChanges(changedRowsIn(conn, CATEGORIES))),
          ),
          sources: redacted(
            labelledIds(
              stableChanges(
                changedRowsIn(conn, SOURCES, { omitInsertedId: true }),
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
            labelledIds(
              stableChanges(
                changedRowsIn(conn, CLEANUPS, { omitInsertedId: true }),
              ),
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

    const media = {
      deleteCommandOwnedStrict: async (asset: unknown, folder: unknown) => {
        const owned = asset as { object_key?: unknown };
        mediaCalls.push({
          call: 'deleteCommandOwnedStrict',
          object_key: owned.object_key,
          folder,
        });
      },
    };

    type ServiceOptions = {
      fence?: PolicyIntegrityFenceService;
      /** The cleanup after commit fails once, as a worker outage would. */
      cleanupFails?: boolean;
    };

    /**
     * The service. #6462 Part 8 changes only this construction; every step
     * and every recording stays as main recorded it.
     */
    function makeService(
      options: ServiceOptions = {},
    ): CategoryIntegrityService {
      const fence = options.fence ?? warmFence;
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
      if (options.cleanupFails) {
        jest
          .spyOn(cleanup, 'processRequest')
          .mockRejectedValueOnce(new Error('cleanup worker unavailable'));
      }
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
      for (const collection of [CATEGORIES, SOURCES, CLEANUPS]) {
        await sideConnection.db!.command({
          collMod: collection,
          validator: {},
        });
      }
    }

    type Latch = 'ready' | 'absent' | Row;

    async function resetLatch(latch: Latch): Promise<void> {
      await states.collection.deleteMany({});
      if (latch === 'absent') return;
      await states.collection.insertOne({
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
        write_epoch: 0,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
        ...(latch === 'ready' ? {} : latch),
      });
    }

    async function seed(
      rows: {
        latch?: Latch;
        categories?: Row[];
        sources?: Row[];
        offers?: Row[];
        registry?: Row[];
      } = {},
    ): Promise<void> {
      mediaCalls.length = 0;
      generatedLabels.clear();
      await clearValidators();
      await Promise.all([
        categories.collection.deleteMany({}),
        offers.collection.deleteMany({}),
        sources.collection.deleteMany({}),
        registries.collection.deleteMany({}),
        cleanups.collection.deleteMany({}),
        lifecycles.collection.deleteMany({}),
        writeCommands.collection.deleteMany({}),
      ]);
      await resetLatch(rows.latch ?? 'ready');
      for (const row of rows.categories ?? []) {
        await categories.collection.insertOne(row);
      }
      for (const row of rows.sources ?? []) {
        await sources.collection.insertOne(row);
      }
      for (const row of rows.offers ?? []) {
        await offers.collection.insertOne(row);
      }
      for (const row of rows.registry ?? []) {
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
      await resetLatch('ready');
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

    /** The step's answer, and every media call it made. */
    async function withMedia(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return redactUuids({ result, media: mediaCalls.splice(0) });
    }

    const sideRows = (name: string) => sideConnection.collection(name);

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

    // ---- withNormalWrite -------------------------------------------------

    /** The latch's answer, and which branch ran. */
    async function normalWrite(service: CategoryIntegrityService) {
      const branches: string[] = [];
      const answer = await withMedia(() =>
        service.withNormalWrite({
          legacy: async () => {
            branches.push('legacy');
            return 'legacy branch answer';
          },
          enforced: async () => {
            branches.push('enforced');
            return 'enforced branch answer';
          },
        }),
      );
      return { answer, branches };
    }

    const withNormalWrite = {
      service: 'CategoryIntegrityService',
      method: 'withNormalWrite',
    };

    it('records the legacy branch while the activation latch is absent', async () => {
      await replay(
        '01-normal-write-legacy-without-latch',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed({ latch: 'absent' }),
      );
    });

    it('records a latch that is not ready blocking both branches', async () => {
      await replay(
        '02-normal-write-latch-applying-blocks-both',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed({ latch: { status: 'applying' } }),
      );
    });

    it('records a ready latch at an older version blocking both branches', async () => {
      await replay(
        '03-normal-write-latch-old-version-blocks-both',
        withNormalWrite,
        () => normalWrite(makeService()),
        () =>
          seed({
            latch: {
              migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION - 1,
            },
          }),
      );
    });

    it('records the enforced branch after a forced readiness check', async () => {
      await replay(
        '04-normal-write-enforced-after-forced-readiness',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed(),
      );
    });

    it('records a ready row under another key as no latch', async () => {
      await replay(
        '05-normal-write-ready-row-under-another-key-is-not-the-latch',
        withNormalWrite,
        () => normalWrite(makeService()),
        () => seed({ latch: { key: 'another-integrity-latch' } }),
      );
    });

    // ---- referenceCounts -------------------------------------------------

    const referenceCounts = {
      service: 'CategoryIntegrityService',
      method: 'referenceCounts',
    };

    it('records direct, normalized and alias references, each offer once', async () => {
      await replay(
        '06-reference-counts-direct-normalized-and-aliases',
        { ...referenceCounts, args: [TRAVEL_ID] },
        () => withMedia(() => makeService().referenceCounts(TRAVEL_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a legacy category with no normalized name', async () => {
      await replay(
        '07-reference-counts-legacy-name-without-normalized',
        { ...referenceCounts, args: [LEGACY_NAME_ID] },
        () => withMedia(() => makeService().referenceCounts(LEGACY_NAME_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a missing category with no alias', async () => {
      await replay(
        '08-reference-counts-missing-category-without-aliases',
        { ...referenceCounts, args: [GONE_ID] },
        () => withMedia(() => makeService().referenceCounts(GONE_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a missing category whose aliases remain', async () => {
      await replay(
        '09-reference-counts-missing-category-with-aliases',
        { ...referenceCounts, args: [MISSING_ID] },
        () => withMedia(() => makeService().referenceCounts(MISSING_ID)),
        () => seed(referenceRows()),
      );
    });

    it('records a normalized name the caller gives, with no category read', async () => {
      await replay(
        '10-reference-counts-normalized-override-skips-the-category-read',
        { ...referenceCounts, args: [TRAVEL_ID, null, 'old name'] },
        () =>
          withMedia(() =>
            makeService().referenceCounts(TRAVEL_ID, undefined, 'old name'),
          ),
        () => seed(referenceRows()),
      );
    });

    it('records the counts read inside the caller transaction', async () => {
      await replay(
        '11-reference-counts-inside-a-caller-transaction',
        {
          ...referenceCounts,
          args: [TRAVEL_ID, 'the caller session'],
        },
        () =>
          withMedia(async () => {
            const service = makeService();
            const session = await connection.startSession();
            try {
              let counts: unknown;
              await session.withTransaction(async () => {
                // Since #6462 Part 10 the counts take a token, here of the
                // caller's own transaction: the same session, so the same
                // commands as the recording made with the session itself.
                counts = await service.referenceCounts(
                  TRAVEL_ID,
                  mongoTokenFor(session),
                );
              });
              return counts;
            } finally {
              await session.endSession();
            }
          }),
        () => seed(referenceRows()),
      );
    });

    // ---- createLegacyCategory --------------------------------------------

    const createLegacyCategory = {
      service: 'CategoryIntegrityService',
      method: 'createLegacyCategory',
    };

    it('records a name that is not text', async () => {
      await replay(
        '12-create-name-not-text',
        { ...createLegacyCategory, args: [42] },
        () => withMedia(() => makeService().createLegacyCategory(42)),
        () => seed(),
      );
    });

    it('records a blank name', async () => {
      await replay(
        '13-create-blank-name',
        { ...createLegacyCategory, args: ['   '] },
        () => withMedia(() => makeService().createLegacyCategory('   ')),
        () => seed(),
      );
    });

    it('records the legacy create before activation', async () => {
      await replay(
        '14-create-legacy-before-activation',
        { ...createLegacyCategory, args: [' Travel Deals '] },
        () =>
          withMedia(() => makeService().createLegacyCategory(' Travel Deals ')),
        () => seed({ latch: 'absent' }),
      );
    });

    it('records the legacy create keeping the display spelling', async () => {
      await replay(
        '15-create-legacy-keeps-display-spelling',
        { ...createLegacyCategory, args: ['  Travel   DEALS  '] },
        () =>
          withMedia(() =>
            makeService().createLegacyCategory('  Travel   DEALS  '),
          ),
        () => seed({ latch: 'absent' }),
      );
    });

    it('records a legacy create of a taken name', async () => {
      await replay(
        '16-create-legacy-duplicate-name',
        { ...createLegacyCategory, args: ['Travel Deals'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Travel Deals')),
        () => seed({ latch: 'absent', categories: [TRAVEL] }),
      );
    });

    it('records a legacy create the store refuses', async () => {
      await replay(
        '17-create-legacy-write-refused',
        { ...createLegacyCategory, args: ['Refused Name'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Refused Name')),
        async () => {
          await seed({ latch: 'absent' });
          await setValidator(CATEGORIES, { name: { $ne: 'Refused Name' } });
        },
      );
    });

    it('records the enforced create', async () => {
      await replay(
        '18-create-enforced',
        { ...createLegacyCategory, args: ['  Fresh   Finds '] },
        () =>
          withMedia(() =>
            makeService().createLegacyCategory('  Fresh   Finds '),
          ),
        () => seed(renameGuardRows()),
      );
    });

    it('records an enforced create of a taken normalized name', async () => {
      await replay(
        '19-create-enforced-existing-normalized-name',
        { ...createLegacyCategory, args: ['FOOD'] },
        () => withMedia(() => makeService().createLegacyCategory('FOOD')),
        () => seed(renameGuardRows()),
      );
    });

    it('records an enforced create of a reserved alias', async () => {
      await replay(
        '20-create-enforced-reserved-alias',
        { ...createLegacyCategory, args: ['Old Deals'] },
        () => withMedia(() => makeService().createLegacyCategory('Old Deals')),
        () => seed(renameGuardRows()),
      );
    });

    it('records the raw duplicate when a legacy row holds the display name', async () => {
      await replay(
        '21-create-enforced-raw-duplicate-on-legacy-name',
        { ...createLegacyCategory, args: ['Gadgets'] },
        () => withMedia(() => makeService().createLegacyCategory('Gadgets')),
        () =>
          seed({
            categories: [category(GADGETS_ID, { name: 'Gadgets' })],
          }),
      );
    });

    it('records the enforced category insert refused', async () => {
      await replay(
        '22-create-enforced-category-insert-refused',
        { ...createLegacyCategory, args: ['Refused Name'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Refused Name')),
        async () => {
          await seed();
          await setValidator(CATEGORIES, { name: { $ne: 'Refused Name' } });
        },
      );
    });

    it('records the enforced alias reservation refused after the insert', async () => {
      await replay(
        '23-create-enforced-alias-upsert-refused',
        { ...createLegacyCategory, args: ['Refused Alias'] },
        () =>
          withMedia(() => makeService().createLegacyCategory('Refused Alias')),
        async () => {
          await seed();
          await setValidator(SOURCES, {
            source_key: { $ne: 'refused alias' },
          });
        },
      );
    });

    it('records a write conflict on the create: it runs again and answers 409', async () => {
      await replay(
        '24-create-enforced-write-conflict-runs-again-and-answers-409',
        {
          ...createLegacyCategory,
          args: ['Fresh Finds'],
          interleaved:
            'another writer creates the same name after the create reads',
        },
        () => {
          afterFirstAnswer(sources, 'findOne', async () => {
            await sideRows(CATEGORIES).insertOne(
              category(fixed(45), {
                name: 'Fresh Finds',
                name_normalized: 'fresh finds',
              }),
            );
          });
          return withMedia(() =>
            makeService().createLegacyCategory('Fresh Finds'),
          );
        },
        () => seed(),
      );
    });

    // ---- updateLegacyCategoryMetadata --------------------------------------

    const updateLegacyCategoryMetadata = {
      service: 'CategoryIntegrityService',
      method: 'updateLegacyCategoryMetadata',
    };

    function update(
      id: Types.ObjectId | string,
      change: { name?: string; image?: string; banner?: string },
      options: ServiceOptions = {},
    ) {
      return withMedia(() =>
        makeService(options).updateLegacyCategoryMetadata(String(id), change),
      );
    }

    it('records an invalid category id', async () => {
      await replay(
        '25-update-invalid-id',
        { ...updateLegacyCategoryMetadata, args: ['not-an-id', {}] },
        () => update('not-an-id', {}),
        () => seed(renameGuardRows()),
      );
    });

    it('records a blank rename', async () => {
      await replay(
        '26-update-blank-name',
        { ...updateLegacyCategoryMetadata, args: [TRAVEL_ID, { name: ' ' }] },
        () => update(TRAVEL_ID, { name: ' ' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records an update before the integrity migration is ready', async () => {
      await replay(
        '27-update-not-ready',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Trips' }],
          fence: 'cold, with no migration marker',
        },
        () => update(TRAVEL_ID, { name: 'Trips' }, { fence: makeFence() }),
        () => seed({ ...renameGuardRows(), latch: 'absent' }),
      );
    });

    it('records a missing category', async () => {
      await replay(
        '28-update-missing-category',
        { ...updateLegacyCategoryMetadata, args: [MISSING_ID, { name: 'X' }] },
        () => update(MISSING_ID, { name: 'X' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a retired category', async () => {
      await replay(
        '29-update-retired-category',
        {
          ...updateLegacyCategoryMetadata,
          args: [RETIRED_ID, { name: 'Back Again' }],
        },
        () => update(RETIRED_ID, { name: 'Back Again' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a legacy row with no lifecycle status as not found', async () => {
      await replay(
        '30-update-legacy-row-without-lifecycle-status',
        {
          ...updateLegacyCategoryMetadata,
          args: [NO_LIFECYCLE_ID, { name: 'Lifecycle Less' }],
        },
        () => update(NO_LIFECYCLE_ID, { name: 'Lifecycle Less' }),
        () =>
          seed({
            categories: [
              {
                _id: NO_LIFECYCLE_ID,
                name: 'No Lifecycle',
                name_normalized: 'no lifecycle',
                revision: 1,
              },
            ],
          }),
      );
    });

    it('records a rename to a name another category holds', async () => {
      await replay(
        '31-update-rename-taken-by-another-category',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'food' }],
        },
        () => update(TRAVEL_ID, { name: 'food' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to a tombstoned alias', async () => {
      await replay(
        '32-update-rename-tombstoned-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Old Deals' }],
        },
        () => update(TRAVEL_ID, { name: 'Old Deals' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to an inactive alias', async () => {
      await replay(
        '33-update-rename-inactive-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Paused' }],
        },
        () => update(TRAVEL_ID, { name: 'Paused' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to an alias another category holds', async () => {
      await replay(
        '34-update-rename-alias-of-another-category',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Snacks' }],
        },
        () => update(TRAVEL_ID, { name: 'Snacks' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename', async () => {
      await replay(
        '35-update-rename',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: '  Trips   Abroad ' }],
        },
        () => update(TRAVEL_ID, { name: '  Trips   Abroad ' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a rename to an alias the category already holds', async () => {
      await replay(
        '36-update-rename-to-own-retained-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Holidays' }],
        },
        () => update(TRAVEL_ID, { name: 'Holidays' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records an empty change, which bumps the revision only', async () => {
      await replay(
        '37-update-empty-change-bumps-revision',
        { ...updateLegacyCategoryMetadata, args: [TRAVEL_ID, {}] },
        () => update(TRAVEL_ID, {}),
        () => seed(renameGuardRows()),
      );
    });

    it('records an image replacing a legacy image, its cleanup left pending', async () => {
      await replay(
        '38-update-image-replaces-legacy-image-cleanup-pending',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a banner replacing a legacy banner', async () => {
      await replay(
        '39-update-banner-replaces-legacy-banner',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { banner: NEW_BANNER }),
        () => seed(renameGuardRows()),
      );
    });

    it('records one url given as image and banner, touched once', async () => {
      await replay(
        '40-update-image-and-banner-one-url-touched-once',
        {
          ...updateLegacyCategoryMetadata,
          args: [
            TRAVEL_ID,
            { name: 'Trips', image: NEW_ICON, banner: NEW_ICON },
          ],
        },
        () =>
          update(TRAVEL_ID, {
            name: 'Trips',
            image: NEW_ICON,
            banner: NEW_ICON,
          }),
        () => seed(renameGuardRows()),
      );
    });

    it('records an image cleared to empty text', async () => {
      await replay(
        '41-update-image-cleared-to-empty',
        { ...updateLegacyCategoryMetadata, args: [TRAVEL_ID, { image: '' }] },
        () => update(TRAVEL_ID, { image: '' }),
        () => seed(renameGuardRows()),
      );
    });

    it('records the same image text replacing only its asset', async () => {
      const asset = ownedAsset('asset-only.png');
      await replay(
        '42-update-same-image-replaces-only-the-asset',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { image: OLD_ICON }],
        },
        () => update(TRAVEL_ID, { image: OLD_ICON }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [{ ...TRAVEL, image_asset: asset }],
          }),
      );
    });

    it('records an image replacing a command-owned asset', async () => {
      const asset = ownedAsset('owned-icon.png');
      await replay(
        '43-update-image-replaces-command-owned-asset',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [
              { ...TRAVEL, image: asset.url as string, image_asset: asset },
            ],
          }),
      );
    });

    it('records a tracked media url touched in the update', async () => {
      await replay(
        '44-update-tracked-media-url-is-touched',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { banner: NEW_BANNER }),
        () =>
          seed({
            ...renameGuardRows(),
            registry: [registryRow(51, NEW_BANNER, 'active')],
          }),
      );
    });

    it('records the registry refusing a url it is deleting', async () => {
      await replay(
        '45-update-registry-refuses-a-deleting-url',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Trips', banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { name: 'Trips', banner: NEW_BANNER }),
        () =>
          seed({
            ...renameGuardRows(),
            registry: [registryRow(52, NEW_BANNER, 'deleting')],
          }),
      );
    });

    it('records a replaced asset the cleanup journal cannot hold', async () => {
      await replay(
        '46-update-journal-not-persisted',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [
              {
                ...withoutField(TRAVEL, 'image'),
                image_asset: {
                  provider: 'legacy-unverified',
                  url: 'https://media.example/categories/unverified.png',
                },
              },
            ],
          }),
      );
    });

    it('records the cleanup after commit failing', async () => {
      await replay(
        '47-update-postcommit-cleanup-fails',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { image: NEW_ICON }],
          cleanup: 'fails once after the commit',
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }, { cleanupFails: true }),
        () => seed(renameGuardRows()),
      );
    });

    it('records a legacy row with no revision', async () => {
      await replay(
        '48-update-legacy-row-without-revision',
        {
          ...updateLegacyCategoryMetadata,
          args: [NO_REVISION_ID, { name: 'Revision Less' }],
        },
        () => update(NO_REVISION_ID, { name: 'Revision Less' }),
        () =>
          seed({
            categories: [
              {
                _id: NO_REVISION_ID,
                name: 'No Revision',
                name_normalized: 'no revision',
                lifecycle_status: 'active',
              },
            ],
          }),
      );
    });

    it('records a revision stored as text, which its compare-and-set misses', async () => {
      await replay(
        '49-update-revision-stored-as-text-conflicts',
        {
          ...updateLegacyCategoryMetadata,
          args: [TEXT_REVISION_ID, { name: 'Text Revision Renamed' }],
        },
        () => update(TEXT_REVISION_ID, { name: 'Text Revision Renamed' }),
        () =>
          seed({
            categories: [
              category(TEXT_REVISION_ID, {
                name: 'Text Revision',
                name_normalized: 'text revision',
                revision: '3',
              }),
            ],
          }),
      );
    });

    it('records the category write refused', async () => {
      await replay(
        '50-update-category-write-refused',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Blocked Rename', banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { name: 'Blocked Rename', banner: NEW_BANNER }),
        async () => {
          await seed({
            ...renameGuardRows(),
            registry: [registryRow(53, NEW_BANNER, 'active')],
          });
          await setValidator(CATEGORIES, { name: { $ne: 'Blocked Rename' } });
        },
      );
    });

    it('records the rename alias reservation refused after the category write', async () => {
      await replay(
        '51-update-alias-upsert-refused',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Blocked Alias', image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { name: 'Blocked Alias', image: NEW_ICON }),
        async () => {
          await seed(renameGuardRows());
          await setValidator(SOURCES, { source_key: { $ne: 'blocked alias' } });
        },
      );
    });

    it('records the cleanup journal write refused after the category write', async () => {
      await replay(
        '52-update-journal-write-refused',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { image: NEW_ICON }],
        },
        () => update(TRAVEL_ID, { image: NEW_ICON }),
        async () => {
          await seed(renameGuardRows());
          await setValidator(CLEANUPS, {
            reason: { $ne: 'legacy-category-replaced' },
          });
        },
      );
    });

    it('records the raw duplicate when a legacy row holds the new display name', async () => {
      await replay(
        '53-update-raw-duplicate-on-legacy-name',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Gadgets' }],
        },
        () => update(TRAVEL_ID, { name: 'Gadgets' }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [
              ...renameGuardRows().categories,
              category(GADGETS_ID, { name: 'Gadgets' }),
            ],
          }),
      );
    });

    it('records a write conflict on the category: the update runs again', async () => {
      await replay(
        '54-update-write-conflict-runs-again',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Trips' }],
          interleaved:
            'another writer sets the icon after the update reads the category',
        },
        () => {
          afterFirstAnswer(categories, 'findOne', async () => {
            await sideRows(CATEGORIES).updateOne(
              { _id: TRAVEL_ID },
              { $set: { icon_key: 'travel' } },
            );
          });
          return update(TRAVEL_ID, { name: 'Trips' });
        },
        () => seed(renameGuardRows()),
      );
    });

    it('records a banner replacing a command-owned banner asset', async () => {
      const asset = ownedAsset('owned-banner.png');
      await replay(
        '55-update-banner-replaces-command-owned-banner-asset',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { banner: NEW_BANNER }],
        },
        () => update(TRAVEL_ID, { banner: NEW_BANNER }),
        () =>
          seed({
            ...renameGuardRows(),
            categories: [{ ...TRAVEL, banner_asset: asset }],
          }),
      );
    });

    // Each rename guard alone: in steps 32 and 33 the alias belongs to
    // another category, so the other-category guard refuses it too.

    it("records a rename to the category's own tombstoned alias, which only the tombstone guard refuses", async () => {
      await replay(
        '56-update-rename-own-tombstoned-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Buried' }],
        },
        () => update(TRAVEL_ID, { name: 'Buried' }),
        () =>
          seed({
            ...renameGuardRows(),
            sources: [
              ...renameGuardRows().sources,
              source(39, TRAVEL_ID, 'legacy', 'buried', { tombstoned: true }),
            ],
          }),
      );
    });

    it("records a rename to the category's own inactive alias, which only the inactive guard refuses", async () => {
      await replay(
        '57-update-rename-own-inactive-alias',
        {
          ...updateLegacyCategoryMetadata,
          args: [TRAVEL_ID, { name: 'Dormant' }],
        },
        () => update(TRAVEL_ID, { name: 'Dormant' }),
        () =>
          seed({
            ...renameGuardRows(),
            sources: [
              ...renameGuardRows().sources,
              source(40, TRAVEL_ID, 'policy-admin', 'dormant', {
                active: false,
              }),
            ],
          }),
      );
    });
  },
);
