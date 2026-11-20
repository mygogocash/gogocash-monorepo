import path from 'node:path';
import { inspect } from 'node:util';

import { ConflictException, HttpException } from '@nestjs/common';
import mongoose, {
  Types,
  type ClientSession,
  type Connection,
  type Model,
} from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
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
import {
  CategoryIntegrityService,
  type CategoryAssignment,
} from './category-integrity.service';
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
 * #6462 Part 9. What `CategoryIntegrityService` returns, logs and writes in
 * the five methods Part 9 moves behind `CategoryIntegrityPort` and
 * `TransactionPort.run`, recorded on the service before the move:
 *   - `reserveLegacyCategoryRenameInSession`, in the caller's transaction:
 *     refused input, every rename guard (each alone too), the reservation,
 *     an alias the category already holds, the caller aborting after it, a
 *     refused write, and a session with no transaction;
 *   - `policyCategoryAssignmentInSession`, in the caller's transaction: each
 *     way a mapped id and a raw category resolve (its own name, a retained
 *     alias of it or of another category, another category's name, a
 *     tombstone, an unknown or retired name), an inactive, missing or
 *     unrevised mapped category, and a refused touch;
 *   - `withPolicyCategoryAssignment`: the bypass with no transaction, refused
 *     input, not ready, the same resolutions inside its own transaction, the
 *     raw-category loader, a writer that refuses, throws a raw duplicate or
 *     has its write refused, a loader that throws, a write conflict, and a
 *     refused touch;
 *   - `withPolicyContentMutation`: refused input, not ready, a missing,
 *     retired or unrevised category, the fenced write, a revision stored as
 *     text, a revision changed after the read, a writer that refuses or
 *     throws a raw duplicate, a write conflict, and a refused compare-and-set;
 *   - `withInvolveCategoryAssignment`: a blank category (the
 *     `withIntegrityMutation` delegation), not ready, a tombstone, a retained
 *     alias of an active or a retired category, an existing active, retired
 *     or unrevised category, a new category, a legacy display name that
 *     refuses the create, an alias held by another row, a writer that refuses
 *     or throws a raw duplicate, a write conflict, and each write refused.
 * The route recordings (#6635) answer HTTP and keep no driver commands, and
 * the admin routes that reach these methods are not recorded, so this spec
 * pins the commands. No existing recording changes.
 *
 * Each command keeps its session: `no transaction`, `starts a transaction`
 * or `in the transaction`, and the commit or abort that ends it. `lsid`,
 * `txnNumber` and `$db` are dropped, and an insert drops its `_id`. The
 * readiness probe's `hello` is kept and driver heartbeats are not. Random
 * request keys read `<random uuid>`. A server-made or service-made id reads
 * `generated-<n>`, numbered within each step; a seeded one keeps its hex. A
 * step's own interleaved write and every validator go through a second
 * client, so they stay out of the command log. Row effects sort each row's
 * keys. Every call to the caller's writer and raw-category loader is
 * listed, with the session it was given.
 *
 * 12:00 on 20 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-20T05:00:00.000Z');
const CATEGORIES = 'categories';
const OFFERS = 'offers';
const SOURCES = 'policy_category_sources';
const STATES = 'policy_integrity_states';
const POLICIES = 'policies';
const LOGGED_COLLECTIONS = new Set([
  CATEGORIES,
  OFFERS,
  SOURCES,
  STATES,
  POLICIES,
  'policy_media_asset_registry',
  'policy_media_cleanup',
  'policy_lifecycle_commands',
  'policy_media_write_commands',
  'brands',
]);

const FIXED_IDS = new Set<string>();

function fixed(serial: number): Types.ObjectId {
  const id = new Types.ObjectId(
    `6462900000000000000${String(serial).padStart(5, '0')}`,
  );
  FIXED_IDS.add(id.toHexString());
  return id;
}

const STATE_ID = fixed(1);
const TRAVEL_ID = fixed(11);
const FOOD_ID = fixed(12);
const RETIRED_ID = fixed(13);
const UNREVISED_ID = fixed(14);
const TEXT_REVISION_ID = fixed(15);
const ZERO_REVISION_ID = fixed(16);
const NO_LIFECYCLE_ID = fixed(17);
const LEGACY_NAME_ID = fixed(18);
const FRACTION_REVISION_ID = fixed(19);
const ELECTRONICS_ID = fixed(20);
const VINTAGE_ID = fixed(33);
const GONE_ID = fixed(31);
const GONE_TWO_ID = fixed(32);
const MISSING_ID = fixed(99);
const WRITER_OFFER_ID = fixed(90);

const UUID_ANYWHERE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

/** This run's database: a stored store error message names it. */
const DATABASE = `recorded_category_assignment_${process.pid}_${Date.now()}`;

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
        for (const row of summarizeMongoCommand(event.commandName, wire)) {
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

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
});
const FOOD = category(FOOD_ID, {
  name: 'Food',
  name_normalized: 'food',
  revision: 2,
});
const RETIRED = category(RETIRED_ID, {
  name: 'Retired',
  name_normalized: 'retired',
  lifecycle_status: 'retired',
  revision: 4,
});
/** An active category no alias names. */
const ELECTRONICS = category(ELECTRONICS_ID, {
  name: 'Electronics',
  name_normalized: 'electronics',
  revision: 6,
});
/** An active legacy row with a display name and no normalized name. */
const VINTAGE = category(VINTAGE_ID, { name: 'Vintage' });

/** The offer the caller's writer and raw-category loader read and write. */
const WRITER_OFFER: Row = {
  _id: WRITER_OFFER_ID,
  source: 'recorded',
  offer_id: 'recorded-offer-90',
  name: 'Recorded offer 90',
  categories: 'Old Travel',
  createdAt: RECORDED_AT,
  updatedAt: RECORDED_AT,
};

/** The categories and aliases every assignment step reads. */
function assignmentRows(): {
  categories: Row[];
  sources: Row[];
  offers: Row[];
} {
  return {
    categories: [TRAVEL, FOOD, RETIRED, ELECTRONICS, VINTAGE],
    sources: [
      source(21, TRAVEL_ID, 'legacy', 'travel deals'),
      source(22, FOOD_ID, 'legacy', 'food'),
      source(23, TRAVEL_ID, 'policy-admin', 'old travel'),
      source(24, FOOD_ID, 'involve', 'snacks'),
      source(25, GONE_ID, 'legacy', 'old deals', {
        active: false,
        tombstoned: true,
      }),
      source(26, GONE_TWO_ID, 'policy-admin', 'paused', { active: false }),
      source(27, RETIRED_ID, 'involve', 'retired picks'),
    ],
    offers: [WRITER_OFFER],
  };
}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'category integrity assignment, recorded service output (#6462 Part 9)',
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
    /** Every call to the caller's writer and raw-category loader. */
    const callerCalls: unknown[] = [];

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/category-integrity/assignment',
      ),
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
          offers: redacted(
            labelledIds(stableChanges(changedRowsIn(conn, OFFERS))),
          ),
          policies: redacted(
            labelledIds(
              stableChanges(
                changedRowsIn(conn, POLICIES, { omitInsertedId: true }),
              ),
            ),
          ),
          states: changedRowsIn(conn, STATES),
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

    // No step reaches a media object: the cleanup and the registry are real,
    // and nothing calls the media service.
    const media = {};

    /**
     * The service. Every step and every recording stays as main recorded
     * it; #6462 Part 9 changes nothing here.
     */
    function makeService(
      fence: PolicyIntegrityFenceService = warmFence,
    ): CategoryIntegrityService {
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
      );
      return new CategoryIntegrityService(
        connection,
        categories,
        policies as never,
        sources as never,
        lifecycles as never,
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
      for (const collection of [CATEGORIES, SOURCES, OFFERS, POLICIES]) {
        await sideConnection.db!.command({
          collMod: collection,
          validator: {},
        });
      }
    }

    async function resetLatch(present: boolean): Promise<void> {
      await states.collection.deleteMany({});
      if (!present) return;
      await states.collection.insertOne({
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
        write_epoch: 0,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
    }

    async function seed(
      rows: {
        latch?: boolean;
        categories?: Row[];
        sources?: Row[];
        offers?: Row[];
        policies?: Row[];
      } = {},
    ): Promise<void> {
      callerCalls.length = 0;
      generatedLabels.clear();
      await clearValidators();
      await Promise.all([
        categories.collection.deleteMany({}),
        offers.collection.deleteMany({}),
        sources.collection.deleteMany({}),
        policies.collection.deleteMany({}),
        registries.collection.deleteMany({}),
        cleanups.collection.deleteMany({}),
        lifecycles.collection.deleteMany({}),
        writeCommands.collection.deleteMany({}),
      ]);
      await resetLatch(rows.latch ?? true);
      for (const row of rows.categories ?? []) {
        await categories.collection.insertOne(row);
      }
      for (const row of rows.sources ?? []) {
        await sources.collection.insertOne(row);
      }
      for (const row of rows.offers ?? []) {
        await offers.collection.insertOne(row);
      }
      for (const row of rows.policies ?? []) {
        await policies.collection.insertOne(row);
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
      await resetLatch(true);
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

    /** The step's answer, and every call the service made to caller code. */
    async function observed(run: () => Promise<unknown>): Promise<unknown> {
      const result = await settled(run);
      return redactUuids({ result, caller: callerCalls.splice(0) });
    }

    const sideRows = (name: string) => sideConnection.collection(name);

    /** The session a caller's function was handed, as the caller sees it. */
    function sessionShape(session: ClientSession | undefined): string {
      if (session === undefined) return 'no session';
      return session.inTransaction()
        ? 'a session in a transaction'
        : 'a session with no transaction';
    }

    /**
     * Runs `side` once, after the first query a model method builds has
     * answered and before the service sends its next command.
     */
    function afterFirstAnswer(
      model: Model<any>,
      method: 'findOne' | 'findOneAndUpdate',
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

    /** The caller's own transaction, as admin's media write hands it over. */
    async function inCallerTransaction(
      work: (session: ClientSession) => Promise<unknown>,
      options: { thenFail?: boolean } = {},
    ): Promise<unknown> {
      const session = await connection.startSession();
      try {
        let value: unknown;
        await session.withTransaction(async () => {
          value = await work(session);
          if (options.thenFail) {
            throw new ConflictException('the caller loses its own write');
          }
        });
        return value;
      } finally {
        await session.endSession();
      }
    }

    /** A session the caller opened with no transaction on it. */
    async function inCallerSessionOnly(
      work: (session: ClientSession) => Promise<unknown>,
    ): Promise<unknown> {
      const session = await connection.startSession();
      try {
        return await work(session);
      } finally {
        await session.endSession();
      }
    }

    type WriterPlan = {
      /** After its write, the writer throws its own 409. */
      refuses?: boolean;
      /** After its write, the writer inserts an alias whose key is taken. */
      duplicate?: boolean;
    };

    /**
     * The caller's writer: records what it was handed, then writes the
     * assignment onto the recorded offer in the session it was given, as
     * admin's offer save does.
     */
    function assignmentWriter(plan: WriterPlan = {}) {
      return async (
        assignment: CategoryAssignment,
        session?: ClientSession,
      ): Promise<unknown> => {
        callerCalls.push({
          call: 'writer',
          assignment,
          session: sessionShape(session),
        });
        await offers.collection.updateOne(
          { _id: WRITER_OFFER_ID },
          { $set: { assignment, written: true } },
          session ? { session } : {},
        );
        if (plan.duplicate) {
          await sources.collection.insertOne(
            {
              category_id: TRAVEL_ID,
              source: 'legacy',
              source_key: 'travel deals',
              request_key: 'the writer collides',
            },
            session ? { session } : {},
          );
        }
        if (plan.refuses) {
          throw new ConflictException('the writer refuses');
        }
        return { written: assignment };
      };
    }

    /**
     * The caller's raw-category loader: reads the recorded offer's category in
     * the session it was given, as admin's offer update does.
     */
    function rawCategoryLoader(options: { fails?: boolean } = {}) {
      return async (session: ClientSession): Promise<unknown> => {
        callerCalls.push({ call: 'loader', session: sessionShape(session) });
        const offer = await offers.collection.findOne(
          { _id: WRITER_OFFER_ID },
          { session },
        );
        if (options.fails) throw new Error('the loader fails');
        return offer?.categories;
      };
    }

    /**
     * The policy writer `PolicyController.upsert` hands over: an upsert of the
     * category's policy in the session it was given.
     */
    function policyWriter(plan: WriterPlan = {}) {
      return async (session: ClientSession): Promise<unknown> => {
        callerCalls.push({ call: 'writer', session: sessionShape(session) });
        await policies.collection.updateOne(
          { category_id: TRAVEL_ID },
          { $set: { locale: 'th', content: { th: 'recorded policy' } } },
          { upsert: true, session },
        );
        if (plan.duplicate) {
          await policies.collection.insertOne(
            { category_id: FOOD_ID, locale: 'th' },
            { session },
          );
        }
        if (plan.refuses) {
          throw new ConflictException('the writer refuses');
        }
        return { saved: 'policy' };
      };
    }

    // ---- reserveLegacyCategoryRenameInSession ---------------------------

    const reserveRename = {
      service: 'CategoryIntegrityService',
      method: 'reserveLegacyCategoryRenameInSession',
    };

    function rename(
      id: Types.ObjectId | string,
      name: unknown,
      options: { thenFail?: boolean } = {},
    ) {
      return observed(() =>
        inCallerTransaction(
          (session) =>
            makeService().reserveLegacyCategoryRenameInSession(
              String(id),
              name,
              session,
            ),
          options,
        ),
      );
    }

    it('records an invalid category id', async () => {
      await replay(
        '01-rename-invalid-category-id',
        {
          ...reserveRename,
          args: ['not-an-id', 'Trips', 'the caller session'],
        },
        () => rename('not-an-id', 'Trips'),
        () => seed(assignmentRows()),
      );
    });

    it('records a blank name', async () => {
      await replay(
        '02-rename-blank-name',
        { ...reserveRename, args: [TRAVEL_ID, '   ', 'the caller session'] },
        () => rename(TRAVEL_ID, '   '),
        () => seed(assignmentRows()),
      );
    });

    it('records the reservation of a new alias in the caller transaction', async () => {
      await replay(
        '03-rename-reserves-a-new-alias',
        {
          ...reserveRename,
          args: [TRAVEL_ID, ' Trips  Abroad ', 'the caller session'],
        },
        () => rename(TRAVEL_ID, ' Trips  Abroad '),
        () => seed(assignmentRows()),
      );
    });

    it('records a rename to a legacy alias the category already holds', async () => {
      await replay(
        '04-rename-own-legacy-alias-held',
        {
          ...reserveRename,
          args: [TRAVEL_ID, 'Travel Deals', 'the caller session'],
        },
        () => rename(TRAVEL_ID, 'Travel Deals'),
        () => seed(assignmentRows()),
      );
    });

    it('records a rename to a key the category holds from another source', async () => {
      await replay(
        '05-rename-own-alias-from-another-source',
        {
          ...reserveRename,
          args: [TRAVEL_ID, 'Old Travel', 'the caller session'],
        },
        () => rename(TRAVEL_ID, 'Old Travel'),
        () => seed(assignmentRows()),
      );
    });

    it('records a rename to a name another category holds', async () => {
      await replay(
        '06-rename-name-another-category-holds',
        { ...reserveRename, args: [TRAVEL_ID, 'FOOD', 'the caller session'] },
        () => rename(TRAVEL_ID, 'FOOD'),
        () =>
          seed({
            ...assignmentRows(),
            sources: assignmentRows().sources.filter(
              (row) => row.source_key !== 'food',
            ),
          }),
      );
    });

    it('records a rename to a tombstoned alias', async () => {
      await replay(
        '07-rename-tombstoned-alias',
        {
          ...reserveRename,
          args: [TRAVEL_ID, 'Old Deals', 'the caller session'],
        },
        () => rename(TRAVEL_ID, 'Old Deals'),
        () => seed(assignmentRows()),
      );
    });

    it('records a rename to an inactive alias', async () => {
      await replay(
        '08-rename-inactive-alias',
        { ...reserveRename, args: [TRAVEL_ID, 'Paused', 'the caller session'] },
        () => rename(TRAVEL_ID, 'Paused'),
        () => seed(assignmentRows()),
      );
    });

    it('records a rename to an alias another category holds', async () => {
      await replay(
        '09-rename-alias-another-category-holds',
        { ...reserveRename, args: [TRAVEL_ID, 'Snacks', 'the caller session'] },
        () => rename(TRAVEL_ID, 'Snacks'),
        () => seed(assignmentRows()),
      );
    });

    it("records a rename to the category's own tombstoned alias, which only the tombstone guard refuses", async () => {
      await replay(
        '10-rename-own-tombstoned-alias',
        { ...reserveRename, args: [TRAVEL_ID, 'Buried', 'the caller session'] },
        () => rename(TRAVEL_ID, 'Buried'),
        () =>
          seed({
            ...assignmentRows(),
            sources: [
              ...assignmentRows().sources,
              source(28, TRAVEL_ID, 'legacy', 'buried', { tombstoned: true }),
            ],
          }),
      );
    });

    it("records a rename to the category's own inactive alias, which only the inactive guard refuses", async () => {
      await replay(
        '11-rename-own-inactive-alias',
        {
          ...reserveRename,
          args: [TRAVEL_ID, 'Dormant', 'the caller session'],
        },
        () => rename(TRAVEL_ID, 'Dormant'),
        () =>
          seed({
            ...assignmentRows(),
            sources: [
              ...assignmentRows().sources,
              source(29, TRAVEL_ID, 'policy-admin', 'dormant', {
                active: false,
              }),
            ],
          }),
      );
    });

    it('records the caller losing its own write after the reservation: nothing stays', async () => {
      await replay(
        '12-rename-caller-aborts-after-the-reservation',
        {
          ...reserveRename,
          args: [TRAVEL_ID, 'Trips', 'the caller session'],
          caller: 'throws its own 409 after the reservation',
        },
        () => rename(TRAVEL_ID, 'Trips', { thenFail: true }),
        () => seed(assignmentRows()),
      );
    });

    it('records the alias reservation refused by the store', async () => {
      await replay(
        '13-rename-alias-write-refused',
        {
          ...reserveRename,
          args: [TRAVEL_ID, 'Refused', 'the caller session'],
        },
        () => rename(TRAVEL_ID, 'Refused'),
        async () => {
          await seed(assignmentRows());
          await setValidator(SOURCES, { source_key: { $ne: 'refused' } });
        },
      );
    });

    it('records a session with no transaction on it', async () => {
      await replay(
        '14-rename-session-with-no-transaction',
        {
          ...reserveRename,
          args: [TRAVEL_ID, 'Trips', 'a caller session with no transaction'],
        },
        () =>
          observed(() =>
            inCallerSessionOnly((session) =>
              makeService().reserveLegacyCategoryRenameInSession(
                String(TRAVEL_ID),
                'Trips',
                session,
              ),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    // ---- policyCategoryAssignmentInSession --------------------------------

    const inSession = {
      service: 'CategoryIntegrityService',
      method: 'policyCategoryAssignmentInSession',
    };

    function assignInSession(policyCategoryId: unknown, rawCategory: unknown) {
      return observed(() =>
        inCallerTransaction((session) =>
          makeService().policyCategoryAssignmentInSession(
            policyCategoryId,
            rawCategory,
            session,
          ),
        ),
      );
    }

    it('records an invalid policy category id', async () => {
      await replay(
        '15-in-session-invalid-policy-category-id',
        {
          ...inSession,
          args: ['not-an-id', 'Travel Deals', 'the caller session'],
        },
        () => assignInSession('not-an-id', 'Travel Deals'),
        () => seed(assignmentRows()),
      );
    });

    it.each([
      ['16-in-session-custom-with-no-raw-category', 'custom', '   '],
      ['17-in-session-no-id-and-no-raw-category', undefined, undefined],
    ])('records %s', async (name, policyCategoryId, rawCategory) => {
      await replay(
        name,
        {
          ...inSession,
          args: [policyCategoryId, rawCategory, 'the caller session'],
        },
        () => assignInSession(policyCategoryId, rawCategory),
        () => seed(assignmentRows()),
      );
    });

    it.each([
      [
        '18-in-session-mapped-and-its-own-name',
        ELECTRONICS_ID,
        ' ELECTRONICS ',
      ],
      [
        '19-in-session-mapped-and-a-retained-alias-of-it',
        TRAVEL_ID,
        'Old Travel',
      ],
      [
        '20-in-session-mapped-and-another-active-category-name',
        TRAVEL_ID,
        'Electronics',
      ],
      [
        '21-in-session-mapped-and-a-retained-alias-of-another-category',
        TRAVEL_ID,
        'Snacks',
      ],
      [
        '22-in-session-mapped-and-a-tombstoned-raw-category',
        TRAVEL_ID,
        'Old Deals',
      ],
      ['23-in-session-mapped-and-an-unknown-raw-category', TRAVEL_ID, 'Gizmos'],
      ['24-in-session-mapped-category-retired', RETIRED_ID, 'Travel Deals'],
      ['25-in-session-mapped-category-missing', MISSING_ID, 'Travel Deals'],
      [
        '26-in-session-custom-and-an-active-category-name',
        'custom',
        'Electronics',
      ],
      ['27-in-session-blank-and-a-retired-category-name', '', 'Retired'],
      [
        '28-in-session-blank-and-an-alias-of-a-retired-category',
        '',
        'Retired Picks',
      ],
      ['29-in-session-mapped-with-no-raw-category', FOOD_ID, undefined],
      ['30-in-session-blank-and-an-inactive-alias-name', '', 'Paused'],
      [
        '31-in-session-mapped-legacy-row-with-a-display-name-only',
        VINTAGE_ID,
        'vintage',
      ],
    ])('records %s', async (name, policyCategoryId, rawCategory) => {
      const mapped =
        policyCategoryId instanceof Types.ObjectId
          ? String(policyCategoryId)
          : policyCategoryId;
      await replay(
        name,
        { ...inSession, args: [mapped, rawCategory, 'the caller session'] },
        () => assignInSession(mapped, rawCategory),
        () => seed(assignmentRows()),
      );
    });

    it('records a mapped category with no revision', async () => {
      await replay(
        '32-in-session-mapped-category-with-no-revision',
        {
          ...inSession,
          args: [UNREVISED_ID, 'Travel Deals', 'the caller session'],
        },
        () => assignInSession(String(UNREVISED_ID), 'Travel Deals'),
        () =>
          seed({
            ...assignmentRows(),
            categories: [
              ...assignmentRows().categories,
              withoutField(
                category(UNREVISED_ID, {
                  name: 'Unrevised',
                  name_normalized: 'unrevised',
                }),
                'revision',
              ),
            ],
          }),
      );
    });

    it('records a session with no transaction on it', async () => {
      await replay(
        '33-in-session-session-with-no-transaction',
        {
          ...inSession,
          args: [TRAVEL_ID, 'Food', 'a caller session with no transaction'],
        },
        () =>
          observed(() =>
            inCallerSessionOnly((session) =>
              makeService().policyCategoryAssignmentInSession(
                String(TRAVEL_ID),
                'Food',
                session,
              ),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    it('records the mapped touch refused by the store', async () => {
      await replay(
        '34-in-session-touch-refused',
        { ...inSession, args: [TRAVEL_ID, 'Food', 'the caller session'] },
        () => assignInSession(String(TRAVEL_ID), 'Food'),
        async () => {
          await seed(assignmentRows());
          await setValidator(CATEGORIES, { revision: { $ne: 4 } });
        },
      );
    });

    // ---- withPolicyCategoryAssignment ----------------------------------

    const withAssignment = {
      service: 'CategoryIntegrityService',
      method: 'withPolicyCategoryAssignment',
    };

    function assign(
      policyCategoryId: unknown,
      rawCategory: unknown,
      plan: WriterPlan = {},
      fence?: PolicyIntegrityFenceService,
    ) {
      return observed(() =>
        makeService(fence).withPolicyCategoryAssignment(
          policyCategoryId,
          rawCategory,
          assignmentWriter(plan),
        ),
      );
    }

    it.each([
      ['35-assign-custom-bypass-with-no-raw-category', 'custom', '   '],
      ['36-assign-blank-bypass-with-no-raw-category', undefined, null],
    ])('records %s', async (name, policyCategoryId, rawCategory) => {
      await replay(
        name,
        { ...withAssignment, args: [policyCategoryId, rawCategory, 'writer'] },
        () => assign(policyCategoryId, rawCategory),
        () => seed(assignmentRows()),
      );
    });

    it('records an invalid policy category id', async () => {
      await replay(
        '37-assign-invalid-policy-category-id',
        { ...withAssignment, args: ['not-an-id', 'Food', 'writer'] },
        () => assign('not-an-id', 'Food'),
        () => seed(assignmentRows()),
      );
    });

    it('records an assignment before the integrity migration is ready', async () => {
      await replay(
        '38-assign-not-ready',
        {
          ...withAssignment,
          args: [TRAVEL_ID, 'Food', 'writer'],
          fence: 'cold, with no migration marker',
        },
        () => assign(String(TRAVEL_ID), 'Food', {}, makeFence()),
        () => seed({ ...assignmentRows(), latch: false }),
      );
    });

    it.each([
      ['39-assign-mapped-and-its-own-name', TRAVEL_ID, 'Travel Deals'],
      ['40-assign-mapped-and-a-retained-alias-of-it', TRAVEL_ID, 'Old  Travel'],
      [
        '41-assign-mapped-and-another-active-category-name',
        TRAVEL_ID,
        'electronics',
      ],
      [
        '42-assign-mapped-and-a-retained-alias-of-another-category',
        TRAVEL_ID,
        'Snacks',
      ],
      [
        '43-assign-mapped-and-a-tombstoned-raw-category',
        TRAVEL_ID,
        'Old Deals',
      ],
      ['44-assign-mapped-category-retired', RETIRED_ID, 'Food'],
      ['45-assign-custom-and-an-aliased-category-name', 'custom', 'Food'],
      ['46-assign-custom-and-an-unknown-raw-category', 'custom', 'Gizmos'],
      ['47-assign-mapped-with-no-raw-category', FOOD_ID, undefined],
      [
        '48-assign-blank-and-an-alias-of-a-retired-category',
        '',
        'Retired Picks',
      ],
      [
        '49-assign-mapped-legacy-row-with-a-display-name-only',
        VINTAGE_ID,
        'Vintage',
      ],
    ])('records %s', async (name, policyCategoryId, rawCategory) => {
      const mapped =
        policyCategoryId instanceof Types.ObjectId
          ? String(policyCategoryId)
          : policyCategoryId;
      await replay(
        name,
        { ...withAssignment, args: [mapped, rawCategory, 'writer'] },
        () => assign(mapped, rawCategory),
        () => seed(assignmentRows()),
      );
    });

    it('records the raw-category loader reading in the transaction, the direct id cleared', async () => {
      await replay(
        '50-assign-loader-reads-in-the-transaction',
        { ...withAssignment, args: ['', 'loader', 'writer'] },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignment(
              '',
              rawCategoryLoader(),
              assignmentWriter(),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    it('records a loader that finds a blank category', async () => {
      await replay(
        '51-assign-loader-blank-raw-category',
        { ...withAssignment, args: ['', 'loader', 'writer'] },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignment(
              '',
              rawCategoryLoader(),
              assignmentWriter(),
            ),
          ),
        () =>
          seed({
            ...assignmentRows(),
            offers: [{ ...WRITER_OFFER, categories: '   ' }],
          }),
      );
    });

    it('records the loader beside a mapped category', async () => {
      await replay(
        '52-assign-loader-with-a-mapped-category',
        { ...withAssignment, args: [FOOD_ID, 'loader', 'writer'] },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignment(
              String(FOOD_ID),
              rawCategoryLoader(),
              assignmentWriter(),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    it('records a loader that throws', async () => {
      await replay(
        '53-assign-loader-throws',
        { ...withAssignment, args: [TRAVEL_ID, 'loader', 'writer'] },
        () =>
          observed(() =>
            makeService().withPolicyCategoryAssignment(
              String(TRAVEL_ID),
              rawCategoryLoader({ fails: true }),
              assignmentWriter(),
            ),
          ),
        () => seed(assignmentRows()),
      );
    });

    it('records a writer that refuses after its write: nothing stays', async () => {
      await replay(
        '54-assign-writer-refuses',
        {
          ...withAssignment,
          args: [TRAVEL_ID, 'Food', 'writer'],
          writer: 'throws its own 409 after its write',
        },
        () => assign(String(TRAVEL_ID), 'Food', { refuses: true }),
        () => seed(assignmentRows()),
      );
    });

    it("records the writer's own raw duplicate", async () => {
      await replay(
        '55-assign-writer-raw-duplicate',
        {
          ...withAssignment,
          args: [TRAVEL_ID, 'Food', 'writer'],
          writer: 'inserts an alias whose key is taken',
        },
        () => assign(String(TRAVEL_ID), 'Food', { duplicate: true }),
        () => seed(assignmentRows()),
      );
    });

    it("records the writer's write refused by the store", async () => {
      await replay(
        '56-assign-writer-write-refused',
        { ...withAssignment, args: [TRAVEL_ID, 'Food', 'writer'] },
        () => assign(String(TRAVEL_ID), 'Food'),
        async () => {
          await seed(assignmentRows());
          await setValidator(OFFERS, { written: { $ne: true } });
        },
      );
    });

    it('records a write conflict on the mapped touch: the assignment runs again', async () => {
      await replay(
        '57-assign-write-conflict-runs-again',
        {
          ...withAssignment,
          args: [TRAVEL_ID, 'Food', 'writer'],
          interleaved:
            'another writer sets the icon after the epoch write, before the touch',
        },
        () => {
          afterFirstAnswer(states, 'findOneAndUpdate', async () => {
            await sideRows(CATEGORIES).updateOne(
              { _id: TRAVEL_ID },
              { $set: { icon_key: 'travel' } },
            );
          });
          return assign(String(TRAVEL_ID), 'Food');
        },
        () => seed(assignmentRows()),
      );
    });

    it('records the mapped touch refused by the store', async () => {
      await replay(
        '58-assign-touch-refused',
        { ...withAssignment, args: [TRAVEL_ID, 'Food', 'writer'] },
        () => assign(String(TRAVEL_ID), 'Food'),
        async () => {
          await seed(assignmentRows());
          await setValidator(CATEGORIES, { revision: { $ne: 4 } });
        },
      );
    });

    // ---- withPolicyContentMutation --------------------------------------

    const contentMutation = {
      service: 'CategoryIntegrityService',
      method: 'withPolicyContentMutation',
    };

    function content(
      id: Types.ObjectId | string,
      plan: WriterPlan = {},
      fence?: PolicyIntegrityFenceService,
    ) {
      return observed(() =>
        makeService(fence).withPolicyContentMutation(
          String(id),
          policyWriter(plan),
        ),
      );
    }

    /** The categories whose revisions the content mutation cannot use. */
    function awkwardRevisionRows(): Row[] {
      return [
        withoutField(
          category(UNREVISED_ID, {
            name: 'Unrevised',
            name_normalized: 'unrevised',
          }),
          'revision',
        ),
        category(TEXT_REVISION_ID, {
          name: 'Text Revision',
          name_normalized: 'text revision',
          revision: '3',
        }),
        category(ZERO_REVISION_ID, {
          name: 'Zero',
          name_normalized: 'zero',
          revision: 0,
        }),
        category(FRACTION_REVISION_ID, {
          name: 'Fraction',
          name_normalized: 'fraction',
          revision: 2.5,
        }),
        withoutField(
          category(NO_LIFECYCLE_ID, {
            name: 'No Lifecycle',
            name_normalized: 'no lifecycle',
          }),
          'lifecycle_status',
        ),
      ];
    }

    function contentRows() {
      return {
        categories: [...assignmentRows().categories, ...awkwardRevisionRows()],
        policies: [
          {
            _id: fixed(81),
            category_id: FOOD_ID,
            locale: 'th',
            createdAt: RECORDED_AT,
            updatedAt: RECORDED_AT,
          },
        ],
      };
    }

    it('records an invalid category id', async () => {
      await replay(
        '59-content-invalid-category-id',
        { ...contentMutation, args: ['not-an-id', 'writer'] },
        () => content('not-an-id'),
        () => seed(contentRows()),
      );
    });

    it('records a content mutation before the integrity migration is ready', async () => {
      await replay(
        '60-content-not-ready',
        {
          ...contentMutation,
          args: [TRAVEL_ID, 'writer'],
          fence: 'cold, with no migration marker',
        },
        () => content(TRAVEL_ID, {}, makeFence()),
        () => seed({ ...contentRows(), latch: false }),
      );
    });

    it.each([
      ['61-content-missing-category', MISSING_ID],
      ['62-content-retired-category', RETIRED_ID],
      ['63-content-row-with-no-lifecycle-status', NO_LIFECYCLE_ID],
      ['64-content-row-with-no-revision', UNREVISED_ID],
      ['65-content-revision-zero', ZERO_REVISION_ID],
      ['66-content-fractional-revision', FRACTION_REVISION_ID],
      ['67-content-revision-stored-as-text', TEXT_REVISION_ID],
      ['68-content-fences-and-writes', TRAVEL_ID],
    ])('records %s', async (name, id) => {
      await replay(
        name,
        { ...contentMutation, args: [id, 'writer'] },
        () => content(id),
        () => seed(contentRows()),
      );
    });

    it('records the revision changed after the read: the compare-and-set misses', async () => {
      await replay(
        '69-content-revision-changed-after-the-read',
        {
          ...contentMutation,
          args: [TRAVEL_ID, 'writer'],
          interleaved: 'another writer bumps the revision after the read',
        },
        () => {
          afterFirstAnswer(categories, 'findOne', async () => {
            await sideRows(CATEGORIES).updateOne(
              { _id: TRAVEL_ID },
              { $inc: { revision: 1 } },
            );
          });
          return content(TRAVEL_ID);
        },
        () => seed(contentRows()),
      );
    });

    it('records a writer that refuses after its write: nothing stays', async () => {
      await replay(
        '70-content-writer-refuses',
        {
          ...contentMutation,
          args: [TRAVEL_ID, 'writer'],
          writer: 'throws its own 409 after its write',
        },
        () => content(TRAVEL_ID, { refuses: true }),
        () => seed(contentRows()),
      );
    });

    it("records the writer's own raw duplicate", async () => {
      await replay(
        '71-content-writer-raw-duplicate',
        {
          ...contentMutation,
          args: [TRAVEL_ID, 'writer'],
          writer: 'inserts a policy for a category that has one',
        },
        () => content(TRAVEL_ID, { duplicate: true }),
        () => seed(contentRows()),
      );
    });

    it('records a write conflict on the compare-and-set: it runs again at the revision read before', async () => {
      await replay(
        '72-content-write-conflict-runs-again',
        {
          ...contentMutation,
          args: [TRAVEL_ID, 'writer'],
          interleaved:
            'another writer sets the icon after the epoch write, before the compare-and-set',
        },
        () => {
          afterFirstAnswer(states, 'findOneAndUpdate', async () => {
            await sideRows(CATEGORIES).updateOne(
              { _id: TRAVEL_ID },
              { $set: { icon_key: 'travel' } },
            );
          });
          return content(TRAVEL_ID);
        },
        () => seed(contentRows()),
      );
    });

    it('records the compare-and-set refused by the store', async () => {
      await replay(
        '73-content-compare-and-set-refused',
        { ...contentMutation, args: [TRAVEL_ID, 'writer'] },
        () => content(TRAVEL_ID),
        async () => {
          await seed(contentRows());
          await setValidator(CATEGORIES, { revision: { $ne: 4 } });
        },
      );
    });

    // ---- withInvolveCategoryAssignment ----------------------------------

    const involveAssignment = {
      service: 'CategoryIntegrityService',
      method: 'withInvolveCategoryAssignment',
    };

    function involve(
      rawCategory: unknown,
      plan: WriterPlan = {},
      fence?: PolicyIntegrityFenceService,
    ) {
      return observed(() =>
        makeService(fence).withInvolveCategoryAssignment(
          rawCategory,
          assignmentWriter(plan),
        ),
      );
    }

    /** The categories and aliases every involve step reads. */
    function involveRows() {
      const rows = assignmentRows();
      return {
        ...rows,
        categories: [
          ...rows.categories,
          category(fixed(41), {
            name: 'Gadgets',
            name_normalized: 'gadgets',
            revision: 5,
          }),
          category(fixed(42), {
            name: 'Toys',
            name_normalized: 'toys',
            lifecycle_status: 'retired',
            revision: 2,
          }),
          withoutField(
            category(UNREVISED_ID, {
              name: 'Unrevised',
              name_normalized: 'unrevised',
            }),
            'revision',
          ),
          { _id: LEGACY_NAME_ID, name: 'Legacy Picks' },
          category(fixed(43), {
            name: 'Books',
            name_normalized: 'books',
            lifecycle_status: 'retired',
            revision: 3,
          }),
          category(fixed(44), {
            name: 'Garden',
            name_normalized: 'garden',
            revision: 2,
          }),
        ],
        sources: [
          ...rows.sources,
          source(45, fixed(43), 'involve', 'books', { active: false }),
          source(46, fixed(44), 'legacy', 'garden', { active: false }),
        ],
      };
    }

    it('records a blank category, which runs the writer in a fenced transaction', async () => {
      await replay(
        '74-involve-blank-delegates-to-the-integrity-mutation',
        { ...involveAssignment, args: ['   ', 'writer'] },
        () => involve('   '),
        () => seed(involveRows()),
      );
    });

    it('records a blank category before the integrity migration is ready', async () => {
      await replay(
        '75-involve-blank-not-ready',
        {
          ...involveAssignment,
          args: [null, 'writer'],
          fence: 'cold, with no migration marker',
        },
        () => involve(null, {}, makeFence()),
        () => seed({ ...involveRows(), latch: false }),
      );
    });

    it('records an involve assignment before the integrity migration is ready', async () => {
      await replay(
        '76-involve-not-ready',
        {
          ...involveAssignment,
          args: ['Gadgets', 'writer'],
          fence: 'cold, with no migration marker',
        },
        () => involve('Gadgets', {}, makeFence()),
        () => seed({ ...involveRows(), latch: false }),
      );
    });

    it.each([
      ['77-involve-global-tombstone', 'Old Deals'],
      ['78-involve-retained-alias-of-an-active-category', ' SNACKS '],
      ['79-involve-retained-alias-of-a-retired-category', 'Retired Picks'],
      ['80-involve-existing-retired-category-with-no-alias', 'Toys'],
      ['81-involve-existing-active-category-with-no-alias', 'Gadgets'],
      ['82-involve-existing-category-with-no-revision', 'Unrevised'],
      ['83-involve-new-category', '  New   Arrivals '],
      ['84-involve-legacy-row-holds-the-display-name', 'Legacy Picks'],
      ['85-involve-retired-category-whose-involve-alias-is-held', 'Books'],
      ['86-involve-active-category-whose-legacy-alias-is-inactive', 'Garden'],
    ])('records %s', async (name, rawCategory) => {
      await replay(
        name,
        { ...involveAssignment, args: [rawCategory, 'writer'] },
        () => involve(rawCategory),
        () => seed(involveRows()),
      );
    });

    it('records a writer that refuses after its write: nothing stays', async () => {
      await replay(
        '87-involve-writer-refuses',
        {
          ...involveAssignment,
          args: ['New Arrivals', 'writer'],
          writer: 'throws its own 409 after its write',
        },
        () => involve('New Arrivals', { refuses: true }),
        () => seed(involveRows()),
      );
    });

    it("records the writer's own raw duplicate", async () => {
      await replay(
        '88-involve-writer-raw-duplicate',
        {
          ...involveAssignment,
          args: ['Gadgets', 'writer'],
          writer: 'inserts an alias whose key is taken',
        },
        () => involve('Gadgets', { duplicate: true }),
        () => seed(involveRows()),
      );
    });

    it("records the writer's own raw duplicate on the blank delegation", async () => {
      await replay(
        '89-involve-blank-writer-raw-duplicate',
        {
          ...involveAssignment,
          args: ['', 'writer'],
          writer: 'inserts an alias whose key is taken',
        },
        () => involve('', { duplicate: true }),
        () => seed(involveRows()),
      );
    });

    it('records a write conflict on the touch: the involve assignment runs again', async () => {
      await replay(
        '90-involve-write-conflict-runs-again',
        {
          ...involveAssignment,
          args: ['Gadgets', 'writer'],
          interleaved:
            'another writer sets the icon after the epoch write, before the touch',
        },
        () => {
          afterFirstAnswer(states, 'findOneAndUpdate', async () => {
            await sideRows(CATEGORIES).updateOne(
              { _id: fixed(41) },
              { $set: { icon_key: 'gadgets' } },
            );
          });
          return involve('Gadgets');
        },
        () => seed(involveRows()),
      );
    });

    it('records the alias tombstones refused by the store', async () => {
      await replay(
        '91-involve-alias-tombstones-refused',
        { ...involveAssignment, args: ['Retired Picks', 'writer'] },
        () => involve('Retired Picks'),
        async () => {
          await seed(involveRows());
          await setValidator(SOURCES, { tombstoned: { $ne: true } });
        },
      );
    });

    it('records the category create refused by the store', async () => {
      await replay(
        '92-involve-category-create-refused',
        { ...involveAssignment, args: ['New Arrivals', 'writer'] },
        () => involve('New Arrivals'),
        async () => {
          await seed(involveRows());
          await setValidator(CATEGORIES, {
            name_normalized: { $ne: 'new arrivals' },
          });
        },
      );
    });

    it('records the involve alias refused by the store after the create', async () => {
      await replay(
        '93-involve-alias-reservation-refused',
        { ...involveAssignment, args: ['New Arrivals', 'writer'] },
        () => involve('New Arrivals'),
        async () => {
          await seed(involveRows());
          await setValidator(SOURCES, { source_key: { $ne: 'new arrivals' } });
        },
      );
    });

    it('records the involve tombstone refused by the store', async () => {
      await replay(
        '94-involve-tombstone-reservation-refused',
        { ...involveAssignment, args: ['Toys', 'writer'] },
        () => involve('Toys'),
        async () => {
          await seed(involveRows());
          await setValidator(SOURCES, { source_key: { $ne: 'toys' } });
        },
      );
    });
  },
);
