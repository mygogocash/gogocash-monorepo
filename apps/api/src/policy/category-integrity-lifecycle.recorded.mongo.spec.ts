import { createHash } from 'node:crypto';
import path from 'node:path';
import { inspect } from 'node:util';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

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
import { CategoryIntegrityService } from './category-integrity.service';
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
 * #6462 Part 10. What `CategoryIntegrityService` returns, logs and writes in
 * the four lifecycle methods Part 10 moves behind `CategoryIntegrityPort` and
 * `TransactionPort.run`, recorded on the service before the move:
 *   - `deleteContent`: each refused input, not ready, a committed command
 *     replayed before the run, a key used for another command (another hash,
 *     and the same hash under another operation), a command still processing
 *     or committed with no response, a missing, retired, changed or
 *     text-revision category, the content delete with and without a policy,
 *     a command-owned banner and a legacy one, each write refused, a write
 *     conflict, the store's duplicate on the command insert (the winner
 *     committed, still processing, or another command), and a winner that
 *     commits after the run began;
 *   - `retire`: refused input, not ready, a replay, a missing, changed or
 *     retired category, each reference that blocks it (a direct offer, an
 *     alias key, the normalized name), the retire with and without aliases, a
 *     legacy row with a display name only, a row with no name, each write
 *     refused, a write conflict and the store's duplicate;
 *   - `purge`: not ready, a retention still running or never set, an active,
 *     changed or missing category, a replay, a reference, the purge with both
 *     media objects, one object held twice, the retention ending this very
 *     instant, each write refused, a write conflict and the store's
 *     duplicate;
 *   - `deleteContentLegacy`: an invalid id, not ready, a missing or retired
 *     category, the delete with its fresh request key, a legacy row with no
 *     revision, and a revision stored as text.
 * The route recordings (#6635) answer HTTP and keep no driver commands, so
 * this spec pins the commands. No existing recording changes.
 *
 * Each command keeps its session: `no transaction`, `starts a transaction`
 * or `in the transaction`, and the commit or abort that ends it. `lsid`,
 * `txnNumber` and `$db` are dropped, and an insert drops its `_id`. A
 * `distinct` keeps its key and query. The readiness probe's `hello` is kept
 * and driver heartbeats are not; the parallel index listing is sorted by
 * collection. Random attempt tokens and request keys read `<random uuid>`. A
 * server-made id reads `generated-<n>`, numbered within each step; a seeded
 * one keeps its hex. A step's own interleaved write, the store's duplicate
 * and every validator go through a second client, so they stay out of the
 * command log. Row effects sort each row's keys.
 *
 * 12:00 on 21 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-21T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1_000;
const CATEGORIES = 'categories';
const OFFERS = 'offers';
const SOURCES = 'policy_category_sources';
const STATES = 'policy_integrity_states';
const POLICIES = 'policies';
const CLEANUPS = 'policy_media_cleanup';
const LIFECYCLES = 'policy_lifecycle_commands';
const LOGGED_COLLECTIONS = new Set([
  CATEGORIES,
  OFFERS,
  SOURCES,
  STATES,
  POLICIES,
  CLEANUPS,
  LIFECYCLES,
  'policy_media_asset_registry',
  'policy_media_write_commands',
  'brands',
]);

const FIXED_IDS = new Set<string>();

function fixed(serial: number): Types.ObjectId {
  const id = new Types.ObjectId(
    `6462100000000000000${String(serial).padStart(5, '0')}`,
  );
  FIXED_IDS.add(id.toHexString());
  return id;
}

const STATE_ID = fixed(1);
const TRAVEL_ID = fixed(11);
const FOOD_ID = fixed(12);
const RETIRED_ID = fixed(13);
const YOUNG_RETIRED_ID = fixed(14);
const UNSCHEDULED_ID = fixed(15);
const TEXT_REVISION_ID = fixed(16);
const NO_REVISION_ID = fixed(17);
const LEGACY_NAME_ID = fixed(18);
const NAMELESS_ID = fixed(19);
const SHARED_ASSET_ID = fixed(20);
const EDGE_ID = fixed(21);
const ELECTRONICS_ID = fixed(22);
const LEGACY_BANNER_ID = fixed(23);
const MISSING_ID = fixed(99);

const UUID_ANYWHERE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

/** This run's database: a stored store error message names it. */
const DATABASE = `recorded_category_lifecycle_${process.pid}_${Date.now()}`;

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
    return redactUuids({ ok: true, value: labelledJson(await run()) });
  } catch (error) {
    return redactUuids(thrown(error));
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

/** The hash the service keys a lifecycle command by. */
function payloadHashOf(
  operation: 'delete-content' | 'retire' | 'purge',
  categoryId: Types.ObjectId,
  expectedRevision: number,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        operation,
        category_id: String(categoryId),
        expected_revision: expectedRevision,
      }),
    )
    .digest('hex');
}

/** A valid command-owned object, as a committed media write stores it. */
function ownedAsset(slot: 'icon' | 'banner', name: string): Row {
  const sha = (slot === 'icon' ? 'c' : 'd').repeat(64);
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `category-aggregate:recorded:${slot}`,
    owner_attempt_token: 'recorded-attempt',
    url: `https://media.example/categories/${name}`,
    bucket: 'media',
    object_key: `categories/recorded/${slot}/${sha}.png`,
    sha256: sha,
    original_name: name,
    content_type: 'image/png',
  };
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

function policy(serial: number, categoryId: Types.ObjectId): Row {
  return {
    _id: fixed(serial),
    category_id: categoryId,
    locale: 'th',
    content: { th: `recorded policy ${serial}` },
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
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

function lifecycleCommand(serial: number, fields: Row): Row {
  return {
    _id: fixed(serial),
    attempt_token: `seeded-attempt-${serial}`,
    attempts: 1,
    createdAt: RECORDED_AT,
    updatedAt: RECORDED_AT,
    ...fields,
  };
}

const RETIRED_AT = new Date(RECORDED_AT.getTime() - 31 * DAY_MS);

const TRAVEL = category(TRAVEL_ID, {
  name: 'Travel Deals',
  name_normalized: 'travel deals',
  revision: 3,
  icon_key: 'travel',
  image: 'https://media.example/categories/travel-icon.png',
  image_asset: ownedAsset('icon', 'travel-icon.png'),
  banner: 'https://media.example/categories/travel-banner.png',
  banner_asset: ownedAsset('banner', 'travel-banner.png'),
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
  retired_at: RETIRED_AT,
  purge_after: new Date(RECORDED_AT.getTime() - DAY_MS),
  image_asset: ownedAsset('icon', 'retired-icon.png'),
  banner_asset: ownedAsset('banner', 'retired-banner.png'),
});
const YOUNG_RETIRED = category(YOUNG_RETIRED_ID, {
  name: 'Young Retired',
  name_normalized: 'young retired',
  lifecycle_status: 'retired',
  revision: 4,
  retired_at: RECORDED_AT,
  purge_after: new Date(RECORDED_AT.getTime() + DAY_MS),
});
const UNSCHEDULED = category(UNSCHEDULED_ID, {
  name: 'Unscheduled',
  name_normalized: 'unscheduled',
  lifecycle_status: 'retired',
  revision: 2,
  retired_at: RETIRED_AT,
});
const TEXT_REVISION = category(TEXT_REVISION_ID, {
  name: 'Text Revision',
  name_normalized: 'text revision',
  revision: '3',
});
/** A legacy row with no revision. */
const NO_REVISION = Object.fromEntries(
  Object.entries(
    category(NO_REVISION_ID, {
      name: 'No Revision',
      name_normalized: 'no revision',
    }),
  ).filter(([key]) => key !== 'revision'),
);
/** A legacy row with a display name and no normalized name. */
const LEGACY_NAME = category(LEGACY_NAME_ID, { name: 'Vintage', revision: 2 });
/** A legacy row with neither name. */
const NAMELESS = category(NAMELESS_ID, { revision: 2 });
/** One object stored as both the image and the banner. */
const SHARED_ASSET = category(SHARED_ASSET_ID, {
  name: 'Shared Asset',
  name_normalized: 'shared asset',
  lifecycle_status: 'retired',
  revision: 3,
  retired_at: RETIRED_AT,
  purge_after: new Date(RECORDED_AT.getTime() - DAY_MS),
  image_asset: ownedAsset('icon', 'shared.png'),
  banner_asset: ownedAsset('icon', 'shared.png'),
});
/** Its retention ends at the frozen instant itself. */
const EDGE = category(EDGE_ID, {
  name: 'Edge',
  name_normalized: 'edge',
  lifecycle_status: 'retired',
  revision: 5,
  retired_at: RETIRED_AT,
  purge_after: RECORDED_AT,
});
/** An active category no alias names. */
const ELECTRONICS = category(ELECTRONICS_ID, {
  name: 'Electronics',
  name_normalized: 'electronics',
  revision: 6,
});
/** A banner stored before command-owned media. */
const LEGACY_BANNER = category(LEGACY_BANNER_ID, {
  name: 'Legacy Banner',
  name_normalized: 'legacy banner',
  revision: 2,
  banner: 'https://media.example/categories/legacy-banner.png',
  banner_asset: {
    provider: 'legacy-unverified',
    ownership: 'legacy-unverified',
    url: 'https://media.example/categories/legacy-banner.png',
  },
});

/** The rows every step reads unless it says otherwise. */
function lifecycleRows(): {
  categories: Row[];
  sources: Row[];
  policies: Row[];
  offers: Row[];
  commands: Row[];
} {
  return {
    categories: [
      TRAVEL,
      FOOD,
      RETIRED,
      YOUNG_RETIRED,
      UNSCHEDULED,
      TEXT_REVISION,
      NO_REVISION,
      LEGACY_NAME,
      NAMELESS,
      SHARED_ASSET,
      EDGE,
      ELECTRONICS,
      LEGACY_BANNER,
    ],
    sources: [
      source(31, TRAVEL_ID, 'legacy', 'travel deals'),
      source(32, TRAVEL_ID, 'involve', 'trips', { revision: 2 }),
      source(33, FOOD_ID, 'legacy', 'food'),
      source(34, RETIRED_ID, 'legacy', 'retired', {
        active: false,
        tombstoned: true,
        retired_at: RETIRED_AT,
        revision: 2,
      }),
      source(35, RETIRED_ID, 'policy-admin', 'old retired'),
      source(36, LEGACY_NAME_ID, 'legacy', 'vintage'),
      source(37, SHARED_ASSET_ID, 'legacy', 'shared asset', {
        active: false,
        tombstoned: true,
        retired_at: RETIRED_AT,
        revision: 2,
      }),
    ],
    policies: [policy(41, TRAVEL_ID), policy(42, RETIRED_ID)],
    offers: [],
    commands: [],
  };
}

type LifecycleDto = { request_key: unknown; expected_revision: unknown };

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'category integrity lifecycle, recorded service output (#6462 Part 10)',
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
    // Another client, for a step's own interleaved writes, the store's
    // duplicate and validators: its commands stay out of the step's command
    // log, and its row changes stay in the effects.
    let sideConnection: Connection;
    let warmFence: PolicyIntegrityFenceService;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(
        __dirname,
        '../test-support/recorded/category-integrity/lifecycle',
      ),
      {
        effects: {
          logs: redacted(everyLogLine()),
          categories: redacted(
            labelledIds(stableChanges(changedRowsIn(conn, CATEGORIES))),
          ),
          sources: redacted(
            labelledIds(stableChanges(changedRowsIn(conn, SOURCES))),
          ),
          policies: redacted(
            labelledIds(stableChanges(changedRowsIn(conn, POLICIES))),
          ),
          cleanups: redacted(
            labelledIds(
              stableChanges(
                changedRowsIn(conn, CLEANUPS, { omitInsertedId: true }),
              ),
            ),
          ),
          lifecycleCommands: redacted(
            labelledIds(
              stableChanges(
                changedRowsIn(conn, LIFECYCLES, { omitInsertedId: true }),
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

    // No step reaches a media object: the cleanup journal and the registry
    // are real, and nothing calls the media service.
    const media = {};

    /**
     * The service on its real adapters. Every step and every recording stays
     * as main recorded it; #6462 Part 10 changes only this constructor.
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

    const VALIDATED = [CATEGORIES, SOURCES, POLICIES, CLEANUPS, LIFECYCLES];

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
      for (const collection of VALIDATED) {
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
        commands?: Row[];
      } = {},
    ): Promise<void> {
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
      for (const row of rows.commands ?? []) {
        await lifecycles.collection.insertOne(row);
      }
    }

    /** The default rows with some added. */
    function rowsWith(extra: {
      offers?: Row[];
      commands?: Row[];
      latch?: boolean;
    }) {
      const rows = lifecycleRows();
      return {
        ...rows,
        offers: [...rows.offers, ...(extra.offers ?? [])],
        commands: [...rows.commands, ...(extra.commands ?? [])],
        latch: extra.latch,
      };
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

    const sideRows = (name: string) => sideConnection.collection(name);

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

    /**
     * The command insert meets the store's own duplicate: `winner` lands
     * first through the second client, then a second insert of its key there
     * is refused with E11000, and the insert answers that refusal. No
     * command of the service's insert reaches the server.
     */
    function duplicateOnCommandInsert(winner: Row): void {
      jest.spyOn(lifecycles, 'create').mockImplementationOnce((async () => {
        await sideRows(LIFECYCLES).insertOne(winner);
        await sideRows(LIFECYCLES).insertOne({
          request_key: winner.request_key,
          payload_hash: 'the second insert of the key',
          category_id: winner.category_id,
          status: 'processing',
          attempt_token: 'the second insert',
          attempts: 1,
        });
        throw new Error('the second insert of the key was not refused');
      }) as never);
    }

    const sideWriteNote =
      'another writer sets the icon after the epoch write, before the first category write';

    /** Another writer changes the category inside the step's first attempt. */
    function conflictOn(categoryId: Types.ObjectId): void {
      afterFirstAnswer(states, 'findOneAndUpdate', async () => {
        await sideRows(CATEGORIES).updateOne(
          { _id: categoryId },
          { $set: { icon_key: 'changed-by-another-writer' } },
        );
      });
    }

    const deleteContentCall = {
      service: 'CategoryIntegrityService',
      method: 'deleteContent',
    };
    const retireCall = {
      service: 'CategoryIntegrityService',
      method: 'retire',
    };
    const purgeCall = { service: 'CategoryIntegrityService', method: 'purge' };
    const legacyDeleteCall = {
      service: 'CategoryIntegrityService',
      method: 'deleteContentLegacy',
    };

    const deleteContent = (
      id: Types.ObjectId | string,
      dto: LifecycleDto,
      fence?: PolicyIntegrityFenceService,
    ) =>
      settled(() => makeService(fence).deleteContent(String(id), dto as never));
    const retire = (
      id: Types.ObjectId | string,
      dto: LifecycleDto,
      fence?: PolicyIntegrityFenceService,
    ) => settled(() => makeService(fence).retire(String(id), dto as never));
    const purge = (
      id: Types.ObjectId | string,
      dto: LifecycleDto,
      fence?: PolicyIntegrityFenceService,
    ) => settled(() => makeService(fence).purge(String(id), dto as never));
    const legacyDelete = (
      id: Types.ObjectId | string,
      fence?: PolicyIntegrityFenceService,
    ) => settled(() => makeService(fence).deleteContentLegacy(String(id)));

    // ---- deleteContent ----------------------------------------------------

    it.each([
      [
        '01-delete-content-invalid-category-id',
        'not-an-id',
        { request_key: 'dc-invalid-id', expected_revision: 3 },
      ],
      [
        '02-delete-content-request-key-not-text',
        TRAVEL_ID,
        { request_key: { $ne: null }, expected_revision: 3 },
      ],
      [
        '03-delete-content-request-key-blank',
        TRAVEL_ID,
        { request_key: '   ', expected_revision: 3 },
      ],
      [
        '04-delete-content-request-key-too-long',
        TRAVEL_ID,
        { request_key: 'k'.repeat(161), expected_revision: 3 },
      ],
      [
        '05-delete-content-revision-not-a-number',
        TRAVEL_ID,
        { request_key: 'dc-revision-nan', expected_revision: 'three' },
      ],
      [
        '06-delete-content-revision-zero',
        TRAVEL_ID,
        { request_key: 'dc-revision-zero', expected_revision: 0 },
      ],
      [
        '07-delete-content-revision-fraction',
        TRAVEL_ID,
        { request_key: 'dc-revision-fraction', expected_revision: 2.5 },
      ],
      [
        '08-delete-content-revision-as-text',
        TRAVEL_ID,
        { request_key: 'dc-revision-text', expected_revision: '3' },
      ],
    ] as const)('records the refused input %s', async (name, id, dto) => {
      await replay(
        name,
        { ...deleteContentCall, args: [id, dto] },
        () => deleteContent(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a delete-content before the integrity migration is ready', async () => {
      const dto = { request_key: 'dc-not-ready', expected_revision: 3 };
      await replay(
        '09-delete-content-not-ready',
        {
          ...deleteContentCall,
          args: [TRAVEL_ID, dto],
          fence: 'cold, with no migration marker',
        },
        () => deleteContent(TRAVEL_ID, dto, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it('records a committed command replayed before any transaction', async () => {
      const dto = { request_key: 'dc-replayed', expected_revision: 3 };
      await replay(
        '10-delete-content-replays-a-committed-command',
        { ...deleteContentCall, args: [TRAVEL_ID, dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(51, {
                  request_key: 'dc-replayed',
                  payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
                  category_id: TRAVEL_ID,
                  operation: 'delete-content',
                  status: 'committed',
                  response: {
                    request_key: 'dc-replayed',
                    operation: 'delete-content',
                    category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
                    policy_deleted: true,
                    cleanup_scheduled: 1,
                  },
                }),
              ],
            }),
          ),
      );
    });

    it('records a key used for another category before any transaction', async () => {
      const dto = { request_key: 'dc-taken', expected_revision: 3 };
      await replay(
        '11-delete-content-key-used-for-another-category',
        { ...deleteContentCall, args: [TRAVEL_ID, dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(52, {
                  request_key: 'dc-taken',
                  payload_hash: payloadHashOf('delete-content', FOOD_ID, 2),
                  category_id: FOOD_ID,
                  operation: 'delete-content',
                  status: 'committed',
                  response: { request_key: 'dc-taken' },
                }),
              ],
            }),
          ),
      );
    });

    it('records a key whose hash matches under another operation', async () => {
      const dto = { request_key: 'dc-other-operation', expected_revision: 3 };
      await replay(
        '12-delete-content-same-hash-under-another-operation',
        { ...deleteContentCall, args: [TRAVEL_ID, dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(53, {
                  request_key: 'dc-other-operation',
                  payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
                  category_id: TRAVEL_ID,
                  operation: 'retire',
                  status: 'committed',
                  response: { request_key: 'dc-other-operation' },
                }),
              ],
            }),
          ),
      );
    });

    it.each([
      ['13-delete-content-command-still-processing', { status: 'processing' }],
      [
        '14-delete-content-committed-command-without-response',
        { status: 'committed' },
      ],
    ] as const)('records %s', async (name, fields) => {
      const dto = { request_key: 'dc-in-flight', expected_revision: 3 };
      await replay(
        name,
        { ...deleteContentCall, args: [TRAVEL_ID, dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(54, {
                  request_key: 'dc-in-flight',
                  payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
                  category_id: TRAVEL_ID,
                  operation: 'delete-content',
                  ...fields,
                }),
              ],
            }),
          ),
      );
    });

    it.each([
      ['15-delete-content-missing-category', MISSING_ID, 3],
      ['16-delete-content-revision-changed', TRAVEL_ID, 2],
      ['17-delete-content-retired-category', RETIRED_ID, 4],
      ['18-delete-content-revision-stored-as-text', TEXT_REVISION_ID, 3],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `dc-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...deleteContentCall, args: [id, dto] },
        () => deleteContent(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records the content delete: banner cleared, policy deleted, the command-owned banner journaled', async () => {
      const dto = { request_key: 'dc-travel', expected_revision: 3 };
      await replay(
        '19-delete-content-clears-the-banner-deletes-the-policy-journals-the-asset',
        { ...deleteContentCall, args: [TRAVEL_ID, dto] },
        () => deleteContent(TRAVEL_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a content delete with no policy and no banner', async () => {
      const dto = { request_key: 'dc-food', expected_revision: 2 };
      await replay(
        '20-delete-content-no-policy-and-no-banner',
        { ...deleteContentCall, args: [FOOD_ID, dto] },
        () => deleteContent(FOOD_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a content delete whose banner predates command-owned media', async () => {
      const dto = { request_key: 'dc-legacy-banner', expected_revision: 2 };
      await replay(
        '21-delete-content-legacy-banner-is-not-journaled',
        { ...deleteContentCall, args: [LEGACY_BANNER_ID, dto] },
        () => deleteContent(LEGACY_BANNER_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it.each([
      [
        '22-delete-content-category-update-refused',
        CATEGORIES,
        { revision: { $ne: 4 } },
      ],
      [
        '23-delete-content-command-insert-refused',
        LIFECYCLES,
        { status: { $ne: 'processing' } },
      ],
      [
        '24-delete-content-cleanup-journal-refused',
        CLEANUPS,
        { reason: { $ne: 'content-delete' } },
      ],
      [
        '25-delete-content-command-commit-refused',
        LIFECYCLES,
        { status: { $ne: 'committed' } },
      ],
    ] as const)('records %s', async (name, collection, validator) => {
      const dto = { request_key: 'dc-refused', expected_revision: 3 };
      await replay(
        name,
        {
          ...deleteContentCall,
          args: [TRAVEL_ID, dto],
          refused: `${collection} ${JSON.stringify(validator)}`,
        },
        () => deleteContent(TRAVEL_ID, dto),
        async () => {
          await seed(lifecycleRows());
          await setValidator(collection, validator);
        },
      );
    });

    it('records a write conflict on the banner clear: the delete runs again', async () => {
      const dto = { request_key: 'dc-conflict', expected_revision: 3 };
      await replay(
        '26-delete-content-write-conflict-runs-again',
        {
          ...deleteContentCall,
          args: [TRAVEL_ID, dto],
          interleaved: sideWriteNote,
        },
        () => {
          conflictOn(TRAVEL_ID);
          return deleteContent(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    const duplicateWinner = (
      serial: number,
      requestKey: string,
      fields: Row,
    ): Row =>
      lifecycleCommand(serial, {
        request_key: requestKey,
        category_id: TRAVEL_ID,
        operation: 'delete-content',
        payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 3),
        ...fields,
      });

    it.each([
      [
        '27-delete-content-duplicate-key-answers-the-committed-winner',
        {
          status: 'committed',
          response: {
            request_key: 'dc-duplicate',
            operation: 'delete-content',
            category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
            policy_deleted: true,
            cleanup_scheduled: 1,
          },
        },
      ],
      [
        '28-delete-content-duplicate-key-winner-still-processing',
        { status: 'processing' },
      ],
      [
        '29-delete-content-duplicate-key-winner-is-another-command',
        {
          status: 'committed',
          payload_hash: payloadHashOf('delete-content', TRAVEL_ID, 2),
          response: { request_key: 'dc-duplicate' },
        },
      ],
    ] as const)('records %s', async (name, fields) => {
      const dto = { request_key: 'dc-duplicate', expected_revision: 3 };
      await replay(
        name,
        {
          ...deleteContentCall,
          args: [TRAVEL_ID, dto],
          interleaved:
            "the winner's command lands, then the command insert meets the store's duplicate",
        },
        () => {
          duplicateOnCommandInsert(duplicateWinner(55, 'dc-duplicate', fields));
          return deleteContent(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it('records a winner that commits after the run began: the run goes again and answers it', async () => {
      const dto = { request_key: 'dc-late-winner', expected_revision: 3 };
      const winner = duplicateWinner(56, 'dc-late-winner', {
        status: 'committed',
        response: {
          request_key: 'dc-late-winner',
          operation: 'delete-content',
          category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
          policy_deleted: true,
          cleanup_scheduled: 1,
        },
      });
      await replay(
        '30-delete-content-a-winner-commits-after-the-run-began',
        {
          ...deleteContentCall,
          args: [TRAVEL_ID, dto],
          interleaved:
            "the winner's committed command lands after the epoch write, before the command read",
        },
        () => {
          afterFirstAnswer(states, 'findOneAndUpdate', async () => {
            await sideRows(LIFECYCLES).insertOne(winner);
          });
          return deleteContent(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    // ---- retire -----------------------------------------------------------

    it('records a retire with a negative revision', async () => {
      const dto = { request_key: 'rt-negative', expected_revision: -1 };
      await replay(
        '31-retire-revision-negative',
        { ...retireCall, args: [FOOD_ID, dto] },
        () => retire(FOOD_ID, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a retire before the integrity migration is ready', async () => {
      const dto = { request_key: 'rt-not-ready', expected_revision: 6 };
      await replay(
        '32-retire-not-ready',
        {
          ...retireCall,
          args: [ELECTRONICS_ID, dto],
          fence: 'cold, with no migration marker',
        },
        () => retire(ELECTRONICS_ID, dto, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it('records a committed retire replayed before any transaction', async () => {
      const dto = { request_key: 'rt-replayed', expected_revision: 6 };
      await replay(
        '33-retire-replays-a-committed-command',
        { ...retireCall, args: [ELECTRONICS_ID, dto] },
        () => retire(ELECTRONICS_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(57, {
                  request_key: 'rt-replayed',
                  payload_hash: payloadHashOf('retire', ELECTRONICS_ID, 6),
                  category_id: ELECTRONICS_ID,
                  operation: 'retire',
                  status: 'committed',
                  response: {
                    request_key: 'rt-replayed',
                    operation: 'retire',
                    category: {
                      _id: ELECTRONICS_ID.toHexString(),
                      revision: 7,
                    },
                  },
                }),
              ],
            }),
          ),
      );
    });

    it.each([
      ['34-retire-missing-category', MISSING_ID, 6],
      ['35-retire-revision-changed', ELECTRONICS_ID, 5],
      ['36-retire-already-retired', RETIRED_ID, 4],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `rt-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...retireCall, args: [id, dto] },
        () => retire(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it.each([
      [
        '37-retire-referenced-by-a-direct-offer',
        FOOD_ID,
        2,
        offer(81, { policy_category_id: FOOD_ID.toHexString() }),
      ],
      [
        '38-retire-referenced-through-an-alias-key',
        TRAVEL_ID,
        3,
        offer(82, { categories_normalized: ['trips'] }),
      ],
      [
        '39-retire-referenced-through-its-normalized-name',
        FOOD_ID,
        2,
        offer(83, { categories_normalized: 'food' }),
      ],
    ] as const)('records %s', async (name, id, revision, reference) => {
      const dto = { request_key: `rt-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...retireCall, args: [id, dto] },
        () => retire(id, dto),
        () => seed(rowsWith({ offers: [reference] })),
      );
    });

    it.each([
      [
        '40-retire-retires-the-category-and-tombstones-its-aliases',
        TRAVEL_ID,
        3,
      ],
      ['41-retire-a-category-with-no-alias', ELECTRONICS_ID, 6],
      ['42-retire-legacy-row-with-a-display-name-only', LEGACY_NAME_ID, 2],
      ['43-retire-row-with-no-name-reads-its-names-in-the-run', NAMELESS_ID, 2],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `rt-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...retireCall, args: [id, dto] },
        () => retire(id, dto),
        () =>
          seed(
            rowsWith({
              // An offer of another category: counted nowhere.
              offers: [offer(84, { categories_normalized: ['electronic'] })],
            }),
          ),
      );
    });

    it.each([
      [
        '44-retire-category-update-refused',
        CATEGORIES,
        { lifecycle_status: { $ne: 'retired' } },
      ],
      [
        '45-retire-alias-update-refused',
        SOURCES,
        { tombstoned: { $ne: true } },
      ],
      [
        '46-retire-command-commit-refused',
        LIFECYCLES,
        { status: { $ne: 'committed' } },
      ],
    ] as const)('records %s', async (name, collection, validator) => {
      const dto = { request_key: 'rt-refused', expected_revision: 3 };
      await replay(
        name,
        {
          ...retireCall,
          args: [TRAVEL_ID, dto],
          refused: `${collection} ${JSON.stringify(validator)}`,
        },
        () => retire(TRAVEL_ID, dto),
        async () => {
          await seed(lifecycleRows());
          await setValidator(collection, validator);
        },
      );
    });

    it('records a write conflict on the retire: it runs again', async () => {
      const dto = { request_key: 'rt-conflict', expected_revision: 3 };
      await replay(
        '47-retire-write-conflict-runs-again',
        { ...retireCall, args: [TRAVEL_ID, dto], interleaved: sideWriteNote },
        () => {
          conflictOn(TRAVEL_ID);
          return retire(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it("records the store's duplicate on the retire's command insert", async () => {
      const dto = { request_key: 'rt-duplicate', expected_revision: 3 };
      await replay(
        '48-retire-duplicate-key-answers-the-committed-winner',
        {
          ...retireCall,
          args: [TRAVEL_ID, dto],
          interleaved:
            "the winner's command lands, then the command insert meets the store's duplicate",
        },
        () => {
          duplicateOnCommandInsert(
            lifecycleCommand(58, {
              request_key: 'rt-duplicate',
              category_id: TRAVEL_ID,
              operation: 'retire',
              payload_hash: payloadHashOf('retire', TRAVEL_ID, 3),
              status: 'committed',
              response: {
                request_key: 'rt-duplicate',
                operation: 'retire',
                category: { _id: TRAVEL_ID.toHexString(), revision: 4 },
              },
            }),
          );
          return retire(TRAVEL_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    // ---- purge ------------------------------------------------------------

    it('records a purge before the integrity migration is ready', async () => {
      const dto = { request_key: 'pg-not-ready', expected_revision: 4 };
      await replay(
        '49-purge-not-ready',
        {
          ...purgeCall,
          args: [RETIRED_ID, dto],
          fence: 'cold, with no migration marker',
        },
        () => purge(RETIRED_ID, dto, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it.each([
      ['50-purge-retention-still-running', YOUNG_RETIRED_ID, 4],
      ['51-purge-retention-never-set', UNSCHEDULED_ID, 2],
      ['52-purge-active-category', TRAVEL_ID, 3],
      ['53-purge-revision-changed', RETIRED_ID, 3],
      ['54-purge-missing-category', MISSING_ID, 4],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `pg-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...purgeCall, args: [id, dto] },
        () => purge(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it('records a committed purge replayed before any transaction', async () => {
      const dto = { request_key: 'pg-replayed', expected_revision: 4 };
      await replay(
        '55-purge-replays-a-committed-command',
        { ...purgeCall, args: [RETIRED_ID, dto] },
        () => purge(RETIRED_ID, dto),
        () =>
          seed(
            rowsWith({
              commands: [
                lifecycleCommand(59, {
                  request_key: 'pg-replayed',
                  payload_hash: payloadHashOf('purge', RETIRED_ID, 4),
                  category_id: RETIRED_ID,
                  operation: 'purge',
                  status: 'committed',
                  response: {
                    request_key: 'pg-replayed',
                    operation: 'purge',
                    category_id: RETIRED_ID.toHexString(),
                    purged: true,
                  },
                }),
              ],
            }),
          ),
      );
    });

    it('records a purge an offer still references', async () => {
      const dto = { request_key: 'pg-referenced', expected_revision: 4 };
      await replay(
        '56-purge-referenced-by-an-offer',
        { ...purgeCall, args: [RETIRED_ID, dto] },
        () => purge(RETIRED_ID, dto),
        () =>
          seed(
            rowsWith({
              offers: [offer(85, { categories_normalized: ['old retired'] })],
            }),
          ),
      );
    });

    it.each([
      [
        '57-purge-deletes-the-category-its-policy-and-journals-both-objects',
        RETIRED_ID,
        4,
      ],
      ['58-purge-one-object-held-twice-is-journaled-once', SHARED_ASSET_ID, 3],
      ['59-purge-at-the-instant-the-retention-ends', EDGE_ID, 5],
    ] as const)('records %s', async (name, id, revision) => {
      const dto = { request_key: `pg-${name}`, expected_revision: revision };
      await replay(
        name,
        { ...purgeCall, args: [id, dto] },
        () => purge(id, dto),
        () => seed(lifecycleRows()),
      );
    });

    it.each([
      [
        '60-purge-cleanup-journal-refused',
        CLEANUPS,
        { reason: { $ne: 'category-purge' } },
      ],
      [
        '61-purge-alias-update-refused',
        SOURCES,
        { purged_at: { $exists: false } },
      ],
      [
        '62-purge-command-commit-refused',
        LIFECYCLES,
        { status: { $ne: 'committed' } },
      ],
    ] as const)('records %s', async (name, collection, validator) => {
      const dto = { request_key: 'pg-refused', expected_revision: 4 };
      await replay(
        name,
        {
          ...purgeCall,
          args: [RETIRED_ID, dto],
          refused: `${collection} ${JSON.stringify(validator)}`,
        },
        () => purge(RETIRED_ID, dto),
        async () => {
          await seed(lifecycleRows());
          await setValidator(collection, validator);
        },
      );
    });

    it('records a write conflict on the purge: it runs again', async () => {
      const dto = { request_key: 'pg-conflict', expected_revision: 4 };
      await replay(
        '63-purge-write-conflict-runs-again',
        { ...purgeCall, args: [RETIRED_ID, dto], interleaved: sideWriteNote },
        () => {
          conflictOn(RETIRED_ID);
          return purge(RETIRED_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    it("records the store's duplicate on the purge's command insert, the winner still processing", async () => {
      const dto = { request_key: 'pg-duplicate', expected_revision: 4 };
      await replay(
        '64-purge-duplicate-key-winner-still-processing',
        {
          ...purgeCall,
          args: [RETIRED_ID, dto],
          interleaved:
            "the winner's command lands, then the command insert meets the store's duplicate",
        },
        () => {
          duplicateOnCommandInsert(
            lifecycleCommand(60, {
              request_key: 'pg-duplicate',
              category_id: RETIRED_ID,
              operation: 'purge',
              payload_hash: payloadHashOf('purge', RETIRED_ID, 4),
              status: 'processing',
            }),
          );
          return purge(RETIRED_ID, dto);
        },
        () => seed(lifecycleRows()),
      );
    });

    // ---- deleteContentLegacy ----------------------------------------------

    it('records a legacy delete with an invalid id', async () => {
      await replay(
        '65-legacy-delete-invalid-id',
        { ...legacyDeleteCall, args: ['not-an-id'] },
        () => legacyDelete('not-an-id'),
        () => seed(lifecycleRows()),
      );
    });

    it('records a legacy delete before the integrity migration is ready', async () => {
      await replay(
        '66-legacy-delete-not-ready',
        {
          ...legacyDeleteCall,
          args: [TRAVEL_ID],
          fence: 'cold, with no migration marker',
        },
        () => legacyDelete(TRAVEL_ID, makeFence()),
        () => seed({ ...lifecycleRows(), latch: false }),
      );
    });

    it.each([
      ['67-legacy-delete-missing-category', MISSING_ID],
      ['68-legacy-delete-retired-category', RETIRED_ID],
      [
        '69-legacy-delete-clears-the-banner-with-a-fresh-request-key',
        TRAVEL_ID,
      ],
      ['70-legacy-delete-row-with-no-revision', NO_REVISION_ID],
      ['71-legacy-delete-revision-stored-as-text', TEXT_REVISION_ID],
    ] as const)('records %s', async (name, id) => {
      await replay(
        name,
        { ...legacyDeleteCall, args: [id] },
        () => legacyDelete(id),
        () => seed(lifecycleRows()),
      );
    });
  },
);
