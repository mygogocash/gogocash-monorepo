import { createHash } from 'node:crypto';

import { Module } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { Brand } from 'src/brand/schemas/brand.schema';
import { CountriesService } from 'src/countries/countries.service';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from 'src/policy/policy-integrity-fence.service';
import { PolicyCategorySource } from 'src/policy/schemas/policy-category-source.schema';
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { PolicyLifecycleCommand } from 'src/policy/schemas/policy-lifecycle-command.schema';
import { PolicyMediaAssetRegistry } from 'src/policy/schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanup } from 'src/policy/schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from 'src/policy/schemas/policy-media-write-command.schema';
import { Policy } from 'src/policy/schemas/policy.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { localMongoDatabaseUri } from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  commandLog,
  pinObjectIds,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  rejectCalls,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { commandLog as wireTextLog } from '../member-activity/testing/recorded-effects';
import { rowChanges } from '../search/testing/search-recording-kit';
import { AdminOfferRoutesRecordedModule } from './offer-routes-recording';

/**
 * #6402 Part 24c: the app, seeds and effects the recorded specs of the two
 * root admin category routes share, `POST /admin/create-category` and
 * `PATCH /admin/update-category/:id`. Part 28 moves the category calls of
 * `admin.service.ts` behind the data-access layer, inside the policy
 * module's wrappers, and replays these recordings unedited. Test-only: no
 * production file imports this.
 *
 * The app is Part 36's `AdminOfferRoutesRecordedModule` (the real
 * `AdminController` and `AdminService`, with the admin scope, roles and audit
 * modules, the category integrity module and the country registry), imported
 * as it is. Only the admin guards are replaced, so the real `RolesGuard` runs
 * and the role and permission gates are recorded. The image store is a
 * stand-in (below). Everything between the routes and MongoDB is real: the
 * integrity switch (`CategoryIntegrityService.withNormalWrite`), its
 * readiness fence, the durable media write and its journal, the cleanup
 * journal and worker, and the media registry.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on the ten collections the routes read or
 * write (`categories`, the category aliases, the integrity marker, the media
 * write journal, the cleanup journal, the media registry, the lifecycle
 * commands the cleanup worker reads, the `offers` and `brands` the registry
 * counts references in, and `policies`, whose indexes the readiness check
 * lists), twice:
 * - `commands`, in the order sent, each as the shared summary with its
 *   transaction, plus every commit and abort
 *   (`brand-grouping/testing/recorded-effects.ts`; it leaves out the
 *   readiness check's `listIndexes`);
 * - `wire`, each as the whole command as the driver put it on the wire, as
 *   one text (`member-activity/testing/recorded-effects.ts`). The replay
 *   compares parsed JSON with `toStrictEqual`, which ignores key order, and
 *   the summary drops a `findAndModify`'s `fields` and `sort`, `limit` and
 *   `singleBatch`. A text compares byte for byte, so every recorded command
 *   is pinned with its key order, the order of its arrays and its read
 *   preference. The texts are sorted (that list cannot show order, and the
 *   readiness check lists nine collections' indexes at once); `commands`
 *   shows the order.
 * Also every row change in the ten collections and in
 * `admin_activity_events`, read through a second connection that does not
 * monitor commands (`search/testing/search-recording-kit.ts`, which writes
 * text outside printable ASCII as `<U+XXXX>`). A row an upsert inserts is
 * shown without its `_id`: the server mints it from the real clock and its
 * own machine bytes. Then every log line, the calls to the image store
 * stand-in, and the store failures a step injected.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. Seeds are stamped 1 Nov 2026.
 * Nothing compares a date with the real clock, so a replay on any day gives
 * the same bytes (the #6849 review's L1). The integrity fence keeps its
 * readiness answer for 10 s of that clock (`READINESS_CACHE_MS`), so the
 * steps of a file run in rising number order, each at least a minute after
 * the one before: every step starts with a stale answer and runs the whole
 * readiness check, as a lone step narrowed with `-t` does.
 *
 * THE IDS. Every `randomUUID()` the code under record draws (the media
 * request key, the attempt, cleanup, compensation and delete tokens, the
 * alias request keys) is a counter restarted per step, on the `node:crypto`
 * module object (the Part 36 lesson). Every id the process mints is the
 * frozen time, a fixed process part and a counter restarted per step.
 */
export const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
/** The admin audit log; each step keeps the rows it gained. */
const AUDIT_ROWS = 'admin_activity_events';
/** 12:00 on 15 Nov 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

/**
 * A fixed, synthetic id: `24c` marks Part 24c, then a group number and a
 * counter. Seeds use it so a recording names the same row on every run.
 */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `24c${group.toString(16).padStart(3, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}

export const categoryId = (n: number) => fixedId(1, n);
const aliasId = (n: number) => fixedId(2, n);
export const commandId = (n: number) => fixedId(3, n);
export const cleanupId = (n: number) => fixedId(4, n);
export const registryId = (n: number) => fixedId(5, n);
const stateId = (n: number) => fixedId(6, n);
export const offerId = (n: number) => fixedId(7, n);

/** The `n`th uuid a step draws, as the counter answers it. */
export const uuidOf = (n: number) =>
  `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`;

/** The image host the seeds and the stand-in use; it cannot resolve. */
export const MEDIA = 'https://media.example.invalid';

/**
 * Who else calls. Every step starts as the recording head office Super
 * Admin; a step's `as` changes that for the step alone.
 */
export const CALLERS = {
  viewer: { role: 'viewer' },
  support: { role: 'support' },
  thailand: { scope: { kind: 'country', countryCodes: ['TH'] } },
  region: { scope: { kind: 'region', regionIds: ['sea'] } },
  emptyRegion: { scope: { kind: 'region', regionIds: ['nowhere'] } },
  noSubject: { sub: '', username: '' },
  custom: (permissions: string[]) => ({
    role: 'synthetic-custom-role',
    permissions,
  }),
};

/** `POST /admin/create-category` with a JSON body. */
export function createCategory(body: unknown): RecordedRequest {
  return { method: 'POST', path: '/admin/create-category', body };
}

/**
 * The same with the JSON text as sent, so a name outside ASCII travels as
 * `\uXXXX` escapes and the recording stays ASCII.
 */
export function createCategoryText(json: string): RecordedRequest {
  return {
    method: 'POST',
    path: '/admin/create-category',
    headers: { 'content-type': 'application/json' },
    body: json,
  };
}

/** `PATCH /admin/update-category/:id` with a JSON body. */
export function updateCategory(id: string, body: unknown): RecordedRequest {
  return { method: 'PATCH', path: `/admin/update-category/${id}`, body };
}

const BOUNDARY = 'SyntheticBoundary24c';

/** The same as a multipart save with image files, as the admin page sends one. */
export function updateCategoryForm(
  id: string,
  fields: Record<string, string>,
  files: Array<{ field: string; name: string }>,
): RecordedRequest {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
    );
  }
  for (const file of files) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: image/png\r\n\r\nsynthetic image bytes of ${file.name}\r\n`,
    );
  }
  return {
    method: 'PATCH',
    path: `/admin/update-category/${id}`,
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body: `${parts.join('')}--${BOUNDARY}--\r\n`,
  };
}

/** One category row. Each step reseeds `categories` from such rows. */
export function categoryRow(n: number, row: Row = {}): Row {
  const name = `Synthetic Category ${n}`;
  return {
    _id: categoryId(n),
    name,
    name_normalized: name.toLowerCase(),
    lifecycle_status: 'active',
    revision: 1,
    image: `${MEDIA}/categories/seed-${n}.png`,
    banner: `${MEDIA}/categories/seed-${n}-banner.png`,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** One category alias (`policy_category_sources`). */
export function aliasRow(n: number, row: Row = {}): Row {
  return {
    _id: aliasId(n),
    category_id: categoryId(n),
    source: 'legacy',
    source_key: `synthetic category ${n}`,
    request_key: `legacy-category:seed-${n}`,
    active: true,
    tombstoned: false,
    revision: 1,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** The durable marker the integrity switch and its fence read. */
function stateRow(row: Row = {}): Row {
  return {
    _id: stateId(1),
    key: CATEGORY_INTEGRITY_STATE_KEY,
    migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
    status: 'ready',
    write_epoch: 0,
    applied_at: SEEDED_AT,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/**
 * A ready marker of ANOTHER migration, stored first in every world: the
 * latch read and the fence's epoch write find the category marker by its
 * key alone, so a read or write that lost the key clause meets this row.
 */
const OTHER_MARKER: Row = {
  _id: stateId(0),
  key: 'synthetic-other-integrity',
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
  status: 'ready',
  write_epoch: 0,
  applied_at: SEEDED_AT,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

/**
 * The integrity switch: `legacy` (no marker, the legacy writers), `ready`
 * (the ready v2 marker, the enforced writers), or a marker that exists but
 * is not ready for v2 writers.
 */
export type SwitchState =
  'legacy' | 'ready' | 'applying' | 'failed' | 'version-1';

/** What each step seeds; a list a step gives replaces the spec's own. */
export type CategoryWorld = {
  categories?: Row[];
  aliases?: Row[];
  commands?: Row[];
  cleanups?: Row[];
  registry?: Row[];
  lifecycle?: Row[];
  offers?: Row[];
  brands?: Row[];
};

/** Calls to the image store stand-in, one list per step. */
const media = callLog();
type MediaMethod =
  | 'replace'
  | 'prepareCommandOwned'
  | 'putCommandOwned'
  | 'deleteCommandOwnedStrict';
/** Per step: the calls (1 is the first) of each method that fail. */
const mediaFailing = new Map<MediaMethod, Set<number>>();
const mediaCalls = new Map<MediaMethod, number>();

/** A store that is down, as the image store stand-in answers a failing call. */
function mediaCall(method: MediaMethod, ...args: unknown[]): void {
  const nth = (mediaCalls.get(method) ?? 0) + 1;
  mediaCalls.set(method, nth);
  const fails = mediaFailing.get(method)?.has(nth) === true;
  media.record(method, ...args, fails ? 'fails' : 'ok');
  if (fails) throw new Error('image store down');
}

type UploadFile = {
  fieldname?: string;
  originalname?: string;
  mimetype?: string;
  size?: number;
  buffer?: Buffer;
};

const fileOf = (file: UploadFile) => ({
  field: file.fieldname ?? null,
  name: file.originalname ?? null,
  type: file.mimetype ?? null,
  size: file.size ?? null,
});

/**
 * A stand-in for `MediaModule`: the four calls the category saves make.
 * - The legacy save hands each image to `replace`: recorded with the file,
 *   the folder and the image it replaces; it answers a stored address.
 * - The enforced save plans each upload with `prepareCommandOwned` and puts
 *   it with `putCommandOwned`: the stand-in plans the object from what it is
 *   given (the folder, the owner key, the attempt token and the bytes'
 *   sha256, as the real service does, in a key layout of its own) and
 *   stores nothing.
 * - The cleanup worker deletes a proven object with
 *   `deleteCommandOwnedStrict`: recorded.
 * Each is `async`, as the real service's are, so a failing call (a step sets
 * one with `failMedia`) rejects and never throws at the call.
 */
@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        replace: async (
          file: UploadFile,
          folder: string,
          existing: unknown,
        ) => {
          mediaCall('replace', fileOf(file), folder, existing ?? null);
          return `${MEDIA}/${folder}/${file.originalname ?? 'image'}`;
        },
        prepareCommandOwned: async (
          file: UploadFile,
          folder: string,
          ownerKey: string,
          ownerAttemptToken: string,
          keyPath?: string,
        ) => {
          mediaCall(
            'prepareCommandOwned',
            fileOf(file),
            folder,
            ownerKey,
            ownerAttemptToken,
            keyPath ?? null,
          );
          const bytes = file.buffer ?? Buffer.alloc(0);
          const name = file.originalname ?? 'image.png';
          const objectKey = `${folder}/${ownerKey.replace(/:/g, '/')}/${ownerAttemptToken}/${name}`;
          return {
            asset: {
              provider: 'r2',
              ownership: 'command-owned',
              owner_key: ownerKey,
              owner_attempt_token: ownerAttemptToken,
              url: `${MEDIA}/${objectKey}`,
              bucket: 'synthetic-bucket',
              object_key: objectKey,
              sha256: createHash('sha256').update(bytes).digest('hex'),
              original_name: name,
              content_type: file.mimetype ?? 'image/png',
              uploaded_at: new Date(),
              size_bytes: bytes.length,
            },
            file,
            access: 'public',
          };
        },
        putCommandOwned: async (prepared: {
          asset: { object_key: string };
        }) => {
          mediaCall('putCommandOwned', prepared.asset.object_key);
          return prepared.asset;
        },
        deleteCommandOwnedStrict: async (
          asset: { object_key?: string },
          folder: string,
        ) => {
          mediaCall(
            'deleteCommandOwnedStrict',
            asset?.object_key ?? null,
            folder,
          );
        },
      },
    },
  ],
  exports: [StoredMediaService],
})
class CategoryMediaStandInModule {}

/**
 * The wire texts with any character outside printable ASCII written as
 * `<U+XXXX>`, as the other effect sources write it, so a recording stays
 * ASCII whatever a command carries.
 */
function asciiTexts(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      const texts = (await source.end()) as string[];
      return texts.map((text) =>
        text.replace(
          /[^\t\n\r -~]/g,
          (ch) =>
            `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
        ),
      );
    },
  };
}

/** An id this process minted (pinned) or one a seed holds (`24c...`). */
function isPinnedId(hex: string): boolean {
  return hex.startsWith('24c') || hex.slice(8, 18) === '0305060402';
}

/**
 * Server-made values, labelled. A row an upsert inserts gets its `_id` from
 * the server (the real clock and the server's own machine bytes), and the
 * cleanup worker then sends that id in its filters. Each such id is written
 * `server-made-<n>`, numbered by its first appearance in the step's ordered
 * commands; the wire texts and the row changes reuse those labels. A
 * server-made id seen first anywhere else fails the step, so a random id
 * never reaches a recording. A transaction the driver runs again after a
 * write conflict starts with `readConcern.afterClusterTime`, which the
 * driver copies from the server's last reply: its value is written
 * `<server cluster time>`, and the field itself stays, so a retry shows.
 */
function serverMadeIds() {
  const labels = new Map<string, string>();
  const labelOf = (hex: string, assign: boolean): string => {
    if (isPinnedId(hex)) return hex;
    const known = labels.get(hex);
    if (known) return known;
    if (!assign) {
      throw new Error(
        `The server-made id ${hex} appears outside the step's commands.`,
      );
    }
    const label = `server-made-${labels.size + 1}`;
    labels.set(hex, label);
    return label;
  };
  const walk = (value: unknown, assign: boolean): unknown => {
    if (Array.isArray(value)) {
      return Array.from(value as unknown[], (inner) => walk(inner, assign));
    }
    if (value && typeof value === 'object') {
      const record = value as Row;
      const keys = Object.keys(record);
      if (keys.length === 1 && typeof record.$oid === 'string') {
        return { $oid: labelOf(record.$oid, assign) };
      }
      if ((record as { _bsontype?: unknown })._bsontype !== undefined) {
        throw new Error('A recorded effect holds a raw BSON value.');
      }
      return Object.fromEntries(
        keys.map((key) => [key, walk(record[key], assign)]),
      );
    }
    return value;
  };
  return {
    commands: (source: EffectSource): EffectSource => ({
      begin() {
        labels.clear();
        return source.begin();
      },
      async end() {
        return walk(await source.end(), true);
      },
    }),
    wire: (source: EffectSource): EffectSource => ({
      begin: () => source.begin(),
      async end() {
        const texts = (await source.end()) as string[];
        return texts
          .map((text) =>
            text
              .replace(
                /\{"\$oid":"([0-9a-f]{24})"\}/g,
                (_all, hex: string) => `{"$oid":"${labelOf(hex, false)}"}`,
              )
              .replace(
                /"afterClusterTime":\{"\$bson":"Timestamp","value":"\d+"\}/g,
                '"afterClusterTime":"<server cluster time>"',
              ),
          )
          .sort();
      },
    }),
    rows: (source: EffectSource): EffectSource => ({
      begin: () => source.begin(),
      async end() {
        return canonicalRowOrder(walk(await source.end(), false) as Row);
      },
    }),
  };
}

const ROW_OP_RANK: Record<string, number> = {
  inserted: 0,
  updated: 1,
  deleted: 2,
};

/**
 * Each collection's row changes in one order whatever the server did: by
 * change, then by the row as text with its keys sorted. `changedRowsIn`
 * breaks a tie between two rows without an `_id` (two rows an upsert
 * inserted) on the row as stored, and the server orders an upserted row's
 * fields as it likes, so two such rows could swap places between runs.
 */
function canonicalRowOrder(changes: Row): Row {
  const out: Row = {};
  for (const [collection, list] of Object.entries(changes)) {
    out[collection] = (list as Array<{ op: string; row: Row }>)
      .map((change) => ({ change, text: JSON.stringify(change.row) }))
      .sort(
        (a, b) =>
          (ROW_OP_RANK[a.change.op] ?? 9) - (ROW_OP_RANK[b.change.op] ?? 9) ||
          (a.text < b.text ? -1 : a.text > b.text ? 1 : 0),
      )
      .map(({ change }) => change);
  }
  return out;
}

async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  await side.collection(collection).deleteMany({});
  if (rows.length > 0) {
    await side
      .collection(collection)
      .insertMany(rows.map((row) => ({ ...row })));
  }
}

/** Installs something for one step and answers how to take it away. */
export type Install = () => () => void;

/** Runs a step with each install in place, and takes them away after. */
export const withInstalled =
  (...installs: Install[]) =>
  async (go: () => Promise<void>): Promise<void> => {
    const restores = installs.map((install) => install());
    try {
      await go();
    } finally {
      for (const restore of restores.reverse()) restore();
    }
  };

export type StepOptions = {
  world?: CategoryWorld;
  state?: SwitchState;
  as?: Row;
  around?: (go: () => Promise<void>) => Promise<void>;
};

type Query = { exec: () => Promise<unknown> };
type QueryMethod = (...args: unknown[]) => Query;

/**
 * Boots the category routes for one spec file and returns its step runner.
 * Each step reseeds every collection it records, pins the id and uuid
 * counters and sets its own clock, so a step never starts from what an
 * earlier one left and a run narrowed to one step replays it. The steps run
 * in rising number order (see THE CLOCK above).
 */
export function useCategoryRoutesApp(
  name: string,
  mongoUri: string,
  caller: Row,
  seeds: () => CategoryWorld,
) {
  let side: Connection;
  let booted: () => Connection = () => {
    throw new Error('The recorded app has not booted yet.');
  };
  let uuids = 0;
  let uuidSpy: jest.SpyInstance | undefined;
  /** The store failures a step injected (`failOn`, `failModel`). */
  const injected = callLog();
  const ids = serverMadeIds();
  const collectionOf = (model: string) =>
    booted().model(model).collection.collectionName;
  const recorded = () => [
    collectionOf(Category.name),
    collectionOf(PolicyCategorySource.name),
    collectionOf(PolicyIntegrityState.name),
    collectionOf(PolicyMediaWriteCommand.name),
    collectionOf(PolicyMediaCleanup.name),
    collectionOf(PolicyMediaAssetRegistry.name),
    collectionOf(PolicyLifecycleCommand.name),
    collectionOf(Offer.name),
    collectionOf(Brand.name),
    collectionOf(Policy.name),
  ];
  const withAudit = () => [...recorded(), AUDIT_ROWS];
  /** The collections whose new rows an upsert can make, ids from the server. */
  const upserted = () =>
    new Set([
      collectionOf(PolicyCategorySource.name),
      collectionOf(PolicyMediaCleanup.name),
      collectionOf(PolicyMediaAssetRegistry.name),
    ]);
  const { replay, connection } = useAdminSlice(name, mongoUri, {
    module: AdminOfferRoutesRecordedModule,
    guards: [
      AuthAdminGuard,
      AdminForwarderGuard,
      RateLimitGuard,
      WebMcpBudgetGuard,
    ],
    user: caller,
    standIns: [[MediaModule, CategoryMediaStandInModule]],
    bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
    env: {
      JWT_ADMIN_SECRET: 'recorded-secret',
      R2_PUBLIC_BASE_URL: MEDIA,
      // Unset: what could change a recording here.
      R2_TRUSTED_EXTRA_ORIGINS: undefined,
      RAILWAY_ENVIRONMENT_NAME: undefined,
      MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
      CRON_ENABLED: undefined,
      SCHEDULER_LOCK_ENABLED: undefined,
    },
    mongo: { monitorCommands: true },
    // The audit rows are read by `rowChanges`, through the second connection.
    newRowsIn: [],
    effects: {
      // In this order: the commands label the server-made ids first.
      commands: ids.commands(commandLog(() => connection(), recorded)),
      wire: asciiTexts(ids.wire(wireTextLog(() => connection(), recorded))),
      rows: ids.rows(rowChanges(() => side, withAudit, upserted)),
      logs: everyLogEffect(),
      media: media.source,
      failures: injected.source,
    },
  });
  booted = connection;

  beforeAll(async () => {
    // The module object itself (a namespace import is a copy): the code under
    // record reads `randomUUID` from it at each call.
    uuidSpy = jest
      .spyOn(
        jest.requireActual<typeof import('node:crypto')>('node:crypto'),
        'randomUUID',
      )
      .mockImplementation(() => {
        uuids += 1;
        return uuidOf(uuids) as ReturnType<
          typeof import('node:crypto').randomUUID
        >;
      });
    side = await mongoose
      .createConnection(
        localMongoDatabaseUri(mongoUri, connection().db.databaseName),
        {
          autoIndex: false,
          autoCreate: false,
          serverSelectionTimeoutMS: 10_000,
        },
      )
      .asPromise();
    // The integrity schemas ship with `autoIndex: false`, and the readiness
    // check refuses an enforced write without its exact indexes: every index
    // exists before the first step, whatever a schema's `autoIndex` says.
    await Promise.all(
      Object.values(connection().models).map((model) => model.createIndexes()),
    );
  });

  afterAll(async () => {
    uuidSpy?.mockRestore();
    await side?.close();
  });

  async function world(
    more: CategoryWorld,
    state: SwitchState,
    stepName: string,
  ): Promise<void> {
    const base = seeds();
    const lists: Array<[string, Row[] | undefined, Row[] | undefined]> = [
      [Category.name, more.categories, base.categories],
      [PolicyCategorySource.name, more.aliases, base.aliases],
      [PolicyMediaWriteCommand.name, more.commands, base.commands],
      [PolicyMediaCleanup.name, more.cleanups, base.cleanups],
      [PolicyMediaAssetRegistry.name, more.registry, base.registry],
      [PolicyLifecycleCommand.name, more.lifecycle, base.lifecycle],
      [Offer.name, more.offers, base.offers],
      [Brand.name, more.brands, base.brands],
      [Policy.name, [], []],
    ];
    for (const [model, stepRows, baseRows] of lists) {
      await replaceRows(side, collectionOf(model), stepRows ?? baseRows ?? []);
    }
    const marker =
      state === 'legacy'
        ? []
        : state === 'ready'
          ? [stateRow()]
          : state === 'version-1'
            ? [stateRow({ migration_version: 1 })]
            : [stateRow({ status: state })];
    await replaceRows(side, collectionOf(PolicyIntegrityState.name), [
      OTHER_MARKER,
      ...marker,
    ]);
    mediaFailing.clear();
    mediaCalls.clear();
    pinObjectIds();
    setStepClock(stepName, STEP_BASE);
    uuids = 0;
  }

  async function run(
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ): Promise<void> {
    await world(opts.world ?? {}, opts.state ?? 'legacy', stepName);
    await asCaller(caller, opts.as ?? {}, async () => {
      const go = () => replay(stepName, req);
      await (opts.around ? opts.around(go) : go());
    });
  }

  let last = Number.NEGATIVE_INFINITY;
  const step = (
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ) => {
    const number = Number.parseInt(stepName, 10);
    if (Number.isNaN(number) || number <= last) {
      throw new Error(
        `Step "${stepName}" needs a number above the step before it: the number is its clock, and the fence keeps its readiness for 10 s of it.`,
      );
    }
    last = number;
    it(stepName, () => run(stepName, req, opts));
  };

  /**
   * The nth call of `model[method]` that `matches` accepts (every call
   * without it) fails WHEN IT RUNS: the query is built, keeps its chain
   * (`.session()`, `.lean()`) and is never sent, so the step's commands lack
   * it. The call is listed in `failures` with its filter (only the filter: a
   * session in the options is not JSON), so a recording shows which call the
   * failure met.
   */
  const failOn =
    (
      model: { name: string },
      method: string,
      nth = 1,
      options: {
        matches?: (args: unknown[]) => boolean;
        /** What the store throws; a plain "mongo down" without it. */
        reason?: () => unknown;
      } = {},
    ): Install =>
    () => {
      const target = booted().model(model.name) as unknown as Record<
        string,
        QueryMethod
      >;
      const original = target[method].bind(target);
      let seen = 0;
      const spy = jest
        .spyOn(target, method)
        .mockImplementation((...args: unknown[]) => {
          const query = original(...args);
          if (options.matches && !options.matches(args)) return query;
          seen += 1;
          if (seen !== nth) return query;
          injected.record({
            model: model.name,
            method,
            nth,
            filter: JSON.parse(JSON.stringify(args[0] ?? null)) as unknown,
          });
          query.exec = () =>
            Promise.reject(
              options.reason ? options.reason() : new Error('mongo down'),
            );
          return query;
        });
      return () => spy.mockRestore();
    };

  /** The nth call of the image store stand-in's `method` fails. */
  const failMedia =
    (method: MediaMethod, nth = 1): Install =>
    () => {
      const set = mediaFailing.get(method) ?? new Set<number>();
      set.add(nth);
      mediaFailing.set(method, set);
      return () => set.delete(nth);
    };

  /** The nth call of a service method rejects, as a store that is down does. */
  const failService =
    (target: object, method: string, nth = 1): Install =>
    () => {
      const spy = rejectCalls(target, method, [nth]);
      return () => spy.mockRestore();
    };

  /**
   * The nth call of a model method that answers a promise (`create`) rejects
   * and sends nothing. The model is the booted app's, found when the step
   * runs. It is listed in `failures`, as `failOn`'s are.
   */
  const failModel =
    (model: { name: string }, method: string, nth = 1): Install =>
    () => {
      const target = booted().model(model.name) as unknown as Record<
        string,
        (...args: unknown[]) => unknown
      >;
      const original = target[method].bind(target);
      let seen = 0;
      const spy = jest
        .spyOn(target, method)
        .mockImplementation((...args: unknown[]) => {
          seen += 1;
          if (seen !== nth) return original(...args);
          injected.record({ model: model.name, method, nth });
          return Promise.reject(new Error('mongo down'));
        });
      return () => spy.mockRestore();
    };

  /**
   * A competitor: `write` runs once through the unmonitored second
   * connection, right BEFORE (`when: 'before'`) or right AFTER (`'after'`)
   * the nth call of `model[method]` that `matches` accepts is sent. The call
   * keeps its query chain (`.session()`, `.lean()`, `.read()`); only its
   * `exec` waits for the competitor. The competitor's row changes belong to
   * the step, as they would in production; its commands are not recorded.
   */
  const competitor =
    (
      model: { name: string },
      method: string,
      when: 'before' | 'after',
      write: (rows: Connection) => Promise<unknown>,
      options: { nth?: number; matches?: (args: unknown[]) => boolean } = {},
    ): Install =>
    () => {
      const target = booted().model(model.name) as unknown as Record<
        string,
        QueryMethod
      >;
      const original = target[method].bind(target);
      let seen = 0;
      const spy = jest
        .spyOn(target, method)
        .mockImplementation((...args: unknown[]) => {
          const query = original(...args);
          if (options.matches && !options.matches(args)) return query;
          seen += 1;
          if (seen !== (options.nth ?? 1)) return query;
          const exec = query.exec.bind(query);
          query.exec = async () => {
            if (when === 'before') await write(side);
            const answer = await exec();
            if (when === 'after') await write(side);
            return answer;
          };
          return query;
        });
      return () => spy.mockRestore();
    };

  return {
    step,
    connection,
    failOn,
    failMedia,
    failService,
    failModel,
    competitor,
  };
}
