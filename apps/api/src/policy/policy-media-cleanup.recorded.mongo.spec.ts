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
const STATES = 'policy_integrity_states';
const LOGGED_COLLECTIONS = new Set([
  CLEANUPS,
  CLEANUPS_FAILING,
  STATES,
  'policy_lifecycle_commands',
  'policy_media_write_commands',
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
    let registries: Model<PolicyMediaAssetRegistry>;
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
          commands: redacted(cleanupCommandLog(conn)),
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
        fence?: PolicyIntegrityFenceService;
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
        },
      };
      const cleanupModel = options.cleanupModel ?? cleanups;
      const adapter = new MongoPolicyMediaCleanupAdapter(
        cleanupModel,
        lifecycles,
        writeCommands,
      );
      return new PolicyMediaCleanupService(
        cleanupModel as never,
        lifecycles as never,
        writeCommands as never,
        media as never,
        new PolicyMediaAssetRegistryService(registryAdapter, registryAdapter),
        options.fence ?? warmFence,
        adapter,
        adapter,
      );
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
    }): Promise<void> {
      mediaCalls.length = 0;
      await Promise.all([
        cleanups.collection.deleteMany({}),
        lifecycles.collection.deleteMany({}),
        writeCommands.collection.deleteMany({}),
        registries.collection.deleteMany({}),
      ]);
      await resetMarker();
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
      await resetMarker();
      warmFence = makeFence();
      await warmFence.assertReady();
    });

    afterAll(async () => {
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
  },
);
