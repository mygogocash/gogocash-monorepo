import { Logger } from '@nestjs/common';
import { resolve } from 'node:path';
import type { Connection } from 'mongoose';

/**
 * Migration program P1 (docs/migration/approved-program.md, section 4): the
 * Nest-side driver write fence. It wraps the write methods of the MongoDB
 * driver copy that Mongoose uses, so a write to a fenced W1 collection is
 * logged in report mode and refused in enforce mode, at the driver.
 *
 * Inert by construction: nothing here runs until installLegacyWriteFence is
 * called, and the boot wiring (S2) calls it only when LEGACY_WRITE_FENCE_MODE
 * is set. Log lines carry collection, operation and code locations only: never
 * documents, filters, ids, values or the connection URI.
 */

/** The 15 app_config collections in packages/db/ddl/draft/app_config.sql. */
export const FENCEABLE_COLLECTIONS: readonly string[] = [
  'admin_regions',
  'all_brand_banners',
  'app_open_popup_sets',
  'auth_provider_availability',
  'banners',
  'countries',
  'flash_sale_campaigns',
  'flash_sale_market_locks',
  'floating_widget_sets',
  'landingrailconfigs',
  'market_app_chrome',
  'market_availability',
  'market_home_layout',
  'specific_page_banners',
  'topbrandconfigs',
];

/**
 * Collection methods the fence wraps when they write (and rename or drop).
 * aggregate is here because a $out or $merge stage writes; a plain pipeline
 * passes through.
 */
export const FENCED_COLLECTION_METHODS: readonly string[] = [
  'insertOne',
  'insertMany',
  'bulkWrite',
  'updateOne',
  'updateMany',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndUpdate',
  'findOneAndReplace',
  'findOneAndDelete',
  'rename',
  'drop',
  'aggregate',
];

/** Collection methods that only read. Never wrapped. */
export const READ_COLLECTION_METHODS: readonly string[] = [
  'findOne',
  'find',
  'options',
  'isCapped',
  'listIndexes',
  'indexExists',
  'indexInformation',
  'estimatedDocumentCount',
  'countDocuments',
  'distinct',
  'indexes',
  'watch',
  'count',
  'listSearchIndexes',
];

/**
 * Index and search-index DDL. Not wrapped: whether enforce refuses DDL is
 * founder flag F2, so these stay as they are until that decision lands.
 */
export const DDL_COLLECTION_METHODS: readonly string[] = [
  'createIndex',
  'createIndexes',
  'dropIndex',
  'dropIndexes',
  'createSearchIndex',
  'createSearchIndexes',
  'dropSearchIndex',
  'updateSearchIndex',
];

/** Bulk-operation builders. Reached only through bulkWrite and insertMany. */
export const INTERNAL_COLLECTION_METHODS: readonly string[] = [
  'initializeOrderedBulkOp',
  'initializeUnorderedBulkOp',
];

export type WriteFenceMode = 'report' | 'enforce';

export interface LegacyWriteFence {
  readonly mode: WriteFenceMode;
  readonly collections: readonly string[];
}

export type WriteFenceLevel = 'log' | 'warn' | 'error';

export type WriteFenceSink = (level: WriteFenceLevel, message: string) => void;

/**
 * The driver module Mongoose resolves: the classes whose prototypes are
 * patched. Only the shape matters here, so tests can pass a fake.
 */
export interface WriteFenceDriver {
  readonly Collection: { readonly prototype: object };
  readonly Db: { readonly prototype: object };
  readonly MongoClient: { readonly prototype: object };
  readonly AggregationCursor: { readonly prototype: object };
}

export interface WriteFenceInstallOptions {
  readonly now?: () => number;
  readonly root?: string;
  readonly sink?: WriteFenceSink;
}

/** A refused write. Carries no error labels, so a transaction aborts. */
export class MigrationWriteFenceError extends Error {
  readonly code = 'LEGACY_WRITE_FENCE';

  constructor(
    readonly collection: string,
    readonly operation: string,
  ) {
    super(`LEGACY_WRITE_FENCE refused ${operation} on ${collection}`);
    this.name = 'MigrationWriteFenceError';
  }
}

const DEDUPE_WINDOW_MS = 60_000;
const DEDUPE_MAX_KEYS = 1_000;

/**
 * Collapses repeated hits. The first hit for a key is logged; later hits
 * inside the window are only counted. The first hit at or after the window
 * is logged with the number of hits it stood in for.
 */
export class WriteFenceDedupe {
  private readonly seen = new Map<
    string,
    { loggedAt: number; suppressed: number }
  >();

  constructor(
    private readonly windowMs = DEDUPE_WINDOW_MS,
    private readonly maxKeys = DEDUPE_MAX_KEYS,
  ) {}

  observe(key: string, now: number): { log: boolean; repeats: number } {
    const entry = this.seen.get(key);
    if (entry === undefined) {
      if (this.seen.size >= this.maxKeys) {
        for (const oldest of this.seen.keys()) {
          this.seen.delete(oldest);
          break;
        }
      }
      this.seen.set(key, { loggedAt: now, suppressed: 0 });
      return { log: true, repeats: 0 };
    }
    if (now - entry.loggedAt < this.windowMs) {
      entry.suppressed += 1;
      return { log: false, repeats: 0 };
    }
    const repeats = entry.suppressed;
    entry.loggedAt = now;
    entry.suppressed = 0;
    return { log: true, repeats };
  }
}

type AnyMethod = (this: unknown, ...args: unknown[]) => unknown;

type OutMergeKind = 'out' | 'merge';

interface OutMergeHit {
  readonly target: string;
  readonly kind: OutMergeKind;
}

interface Recorder {
  readonly mode: WriteFenceMode;
  readonly fenced: ReadonlySet<string>;
  readonly root: string;
  readonly now: () => number;
  readonly sink: WriteFenceSink;
  readonly dedupe: WriteFenceDedupe;
}

interface Installation {
  readonly signature: string;
  readonly handle: { uninstall(): void };
}

const SELF_FILE = __filename;
const DEFAULT_ROOT = resolve(__dirname, '..');
const ENTRY_FILES = new Set(['main.js', 'main.ts', 'worker.js', 'worker.ts']);
const NAMED_FRAME = /^\s*at (?:async )?(.+?) \((.+):\d+:\d+\)$/;
const NAMELESS_FRAME = /^\s*at (?:async )?(.+):\d+:\d+$/;
const SITE_UNSAFE = /[^A-Za-z0-9_.$<>#/-]/g;
const SITE_MAX_LENGTH = 160;

const nestLogger = new Logger('MigrationWriteFence');
const installations = new Map<object, Installation>();

/** Depth of insertMany calls in progress; their inner bulkWrite is not a second hit. */
let insertManyDepth = 0;

function defaultSink(level: WriteFenceLevel, message: string): void {
  if (level === 'error') nestLogger.error(message);
  else if (level === 'warn') nestLogger.warn(message);
  else nestLogger.log(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The stack of the code that called the wrapper, without the wrapper itself. */
function captureStack(): string {
  const holder: { stack?: string } = {};
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 64;
  try {
    Error.captureStackTrace(holder, captureStack);
  } finally {
    Error.stackTraceLimit = limit;
  }
  return holder.stack ?? '';
}

interface StackFrame {
  readonly fn: string;
  readonly file: string;
}

function parseStackFrames(stack: string): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of stack.split('\n')) {
    const named = NAMED_FRAME.exec(line);
    if (named !== null) {
      frames.push({ fn: named[1] ?? '<anonymous>', file: named[2] ?? '' });
      continue;
    }
    const nameless = NAMELESS_FRAME.exec(line);
    if (nameless !== null) {
      frames.push({ fn: '<anonymous>', file: nameless[1] ?? '' });
    }
  }
  return frames;
}

function formatSite(file: string, fn: string, root: string): string {
  const bracket = fn.indexOf(' [as ');
  const name = bracket === -1 ? fn : fn.slice(0, bracket);
  const relative = file.slice(root.length + 1).replace(/\.js$/, '.ts');
  return `${relative}#${name === '' ? '<anonymous>' : name}`
    .replace(SITE_UNSAFE, '_')
    .slice(0, SITE_MAX_LENGTH);
}

/**
 * The application frames of a write, innermost first. `site` is the innermost
 * app frame that made the write. `entry` is the outermost app frame that is not
 * a process entry file (main or worker), omitted when it equals the site.
 * With no app frame (Model.aggregate writes, for one) the site is `unknown`.
 */
export function resolveWriteCallSite(
  stack: string,
  root: string,
  selfFile: string,
): { site: string; entry?: string } {
  const prefix = `${root}/`;
  const appFrames: Array<{ rel: string; text: string }> = [];
  for (const frame of parseStackFrames(stack)) {
    if (
      !frame.file.startsWith(prefix) ||
      frame.file === selfFile ||
      frame.file.includes('/node_modules/')
    ) {
      continue;
    }
    appFrames.push({
      rel: frame.file.slice(prefix.length),
      text: formatSite(frame.file, frame.fn, root),
    });
  }
  if (appFrames.length === 0) return { site: 'unknown' };
  const site = appFrames[0].text;
  let entry: string | undefined;
  for (const frame of appFrames) {
    if (!ENTRY_FILES.has(frame.rel)) entry = frame.text;
  }
  return entry === undefined || entry === site ? { site } : { site, entry };
}

/** Logs one hit on a fenced target. Returns true when the write must be refused. */
function observeHit(rec: Recorder, collection: string, op: string): boolean {
  const { site, entry } = resolveWriteCallSite(
    captureStack(),
    rec.root,
    SELF_FILE,
  );
  const key = `${rec.mode}|${collection}|${op}|${site}|${entry ?? ''}`;
  const { log, repeats } = rec.dedupe.observe(key, rec.now());
  if (log) {
    const entrySuffix = entry === undefined ? '' : ` entry=${entry}`;
    const repeatSuffix = repeats > 0 ? ` repeats=${repeats}` : '';
    const detail = `collection=${collection} op=${op} site=${site}${entrySuffix}${repeatSuffix}`;
    if (rec.mode === 'enforce') {
      rec.sink('error', `write-fence refused ${detail}`);
    } else {
      rec.sink('warn', `write-fence report ${detail}`);
    }
  }
  return rec.mode === 'enforce';
}

function collectionTarget(self: unknown): string | undefined {
  if (!isObject(self)) return undefined;
  const name = self.collectionName;
  return typeof name === 'string' ? name : undefined;
}

/** The collection a `{ coll }` value names, or undefined for any other shape. */
function collOf(value: unknown): string | undefined {
  if (isObject(value) && typeof value.coll === 'string') return value.coll;
  return undefined;
}

/** The target of one $out or $merge stage value. Any unknown shape is `?`. */
function outMergeTarget(kind: OutMergeKind, value: unknown): string {
  if (typeof value === 'string') return value;
  if (kind === 'out') return collOf(value) ?? '?';
  if (!isObject(value)) return '?';
  const into = value.into;
  if (typeof into === 'string') return into;
  return collOf(into) ?? '?';
}

/** The first top-level $out or $merge stage that targets a fenced collection (or an unknown shape). */
function stageHit(
  stage: unknown,
  fenced: ReadonlySet<string>,
): OutMergeHit | undefined {
  if (!isObject(stage)) return undefined;
  for (const kind of ['out', 'merge'] as const) {
    const key = `$${kind}`;
    if (Object.prototype.hasOwnProperty.call(stage, key)) {
      const target = outMergeTarget(kind, stage[key]);
      if (target === '?' || fenced.has(target)) return { target, kind };
    }
  }
  return undefined;
}

function pipelineHit(
  pipeline: unknown,
  fenced: ReadonlySet<string>,
): OutMergeHit | undefined {
  if (!Array.isArray(pipeline)) return undefined;
  for (const stage of pipeline) {
    const hit = stageHit(stage, fenced);
    if (hit !== undefined) return hit;
  }
  return undefined;
}

/**
 * The first fenced collection a MongoClient.bulkWrite touches, by each model's
 * namespace after the first dot. A malformed models value or namespace is `?`.
 */
function clientBulkWriteTarget(
  models: unknown,
  fenced: ReadonlySet<string>,
): string | undefined {
  if (!Array.isArray(models)) return '?';
  for (const model of models) {
    const namespace = isObject(model) ? model.namespace : undefined;
    if (typeof namespace !== 'string') return '?';
    const dot = namespace.indexOf('.');
    if (dot === -1) return '?';
    const collection = namespace.slice(dot + 1);
    if (fenced.has(collection)) return collection;
  }
  return undefined;
}

function wrapCollectionWrite(
  rec: Recorder,
  op: string,
  original: AnyMethod,
  skip: () => boolean = () => false,
): AnyMethod {
  return function fencedCollectionWrite(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    const collection = collectionTarget(this);
    if (
      collection !== undefined &&
      rec.fenced.has(collection) &&
      !skip() &&
      observeHit(rec, collection, op)
    ) {
      return Promise.reject(new MigrationWriteFenceError(collection, op));
    }
    return original.apply(this, args);
  };
}

function wrapInsertMany(rec: Recorder, original: AnyMethod): AnyMethod {
  return function fencedInsertMany(this: unknown, ...args: unknown[]): unknown {
    const collection = collectionTarget(this);
    if (
      collection !== undefined &&
      rec.fenced.has(collection) &&
      observeHit(rec, collection, 'insertMany')
    ) {
      return Promise.reject(
        new MigrationWriteFenceError(collection, 'insertMany'),
      );
    }
    insertManyDepth += 1;
    try {
      return original.apply(this, args);
    } finally {
      insertManyDepth -= 1;
    }
  };
}

function wrapRename(rec: Recorder, original: AnyMethod): AnyMethod {
  return function fencedRename(this: unknown, ...args: unknown[]): unknown {
    const newName = typeof args[0] === 'string' ? args[0] : undefined;
    const collection = [collectionTarget(this), newName].find(
      (name): name is string => name !== undefined && rec.fenced.has(name),
    );
    if (collection !== undefined && observeHit(rec, collection, 'rename')) {
      return Promise.reject(new MigrationWriteFenceError(collection, 'rename'));
    }
    return original.apply(this, args);
  };
}

/**
 * The `out` option of Collection.aggregate and Db.aggregate (the second
 * argument). The driver appends `{ $out: options.out }` to the pipeline only
 * when the value is a string, so only a string names a write target.
 */
function outOptionHit(
  options: unknown,
  fenced: ReadonlySet<string>,
): OutMergeHit | undefined {
  if (!isObject(options)) return undefined;
  const out = options.out;
  if (typeof out !== 'string' || !fenced.has(out)) return undefined;
  return { target: out, kind: 'out' };
}

/**
 * Collection.aggregate and Db.aggregate. Both are synchronous, so a refusal
 * throws. A write comes from a $out or $merge stage or from the `out` option.
 */
function wrapPipeline(
  rec: Recorder,
  original: AnyMethod,
  opPrefix: 'aggregate' | 'db.aggregate',
): AnyMethod {
  return function fencedPipeline(this: unknown, ...args: unknown[]): unknown {
    const hit =
      pipelineHit(args[0], rec.fenced) ?? outOptionHit(args[1], rec.fenced);
    if (hit !== undefined) {
      const op = `${opPrefix}.${hit.kind}`;
      if (observeHit(rec, hit.target, op)) {
        throw new MigrationWriteFenceError(hit.target, op);
      }
    }
    return original.apply(this, args);
  };
}

/** AggregationCursor.addStage. out() and merge-by-stage both reach it. */
function wrapAddStage(rec: Recorder, original: AnyMethod): AnyMethod {
  return function fencedAddStage(this: unknown, ...args: unknown[]): unknown {
    const hit = stageHit(args[0], rec.fenced);
    if (hit !== undefined) {
      const op = `cursor.${hit.kind}`;
      if (observeHit(rec, hit.target, op)) {
        throw new MigrationWriteFenceError(hit.target, op);
      }
    }
    return original.apply(this, args);
  };
}

/** MongoClient.bulkWrite, which Mongoose Connection.bulkWrite also reaches. */
function wrapClientBulkWrite(rec: Recorder, original: AnyMethod): AnyMethod {
  return function fencedClientBulkWrite(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    const collection = clientBulkWriteTarget(args[0], rec.fenced);
    if (
      collection !== undefined &&
      observeHit(rec, collection, 'client.bulkWrite')
    ) {
      return Promise.reject(
        new MigrationWriteFenceError(collection, 'client.bulkWrite'),
      );
    }
    return original.apply(this, args);
  };
}

type Patch = (
  proto: object,
  name: string,
  make: (original: AnyMethod) => AnyMethod,
) => void;

function installWrappers(
  rec: Recorder,
  driver: WriteFenceDriver,
  patch: Patch,
): void {
  const collection = driver.Collection.prototype;
  patch(collection, 'insertOne', (original) =>
    wrapCollectionWrite(rec, 'insertOne', original),
  );
  patch(collection, 'insertMany', (original) => wrapInsertMany(rec, original));
  patch(collection, 'bulkWrite', (original) =>
    wrapCollectionWrite(rec, 'bulkWrite', original, () => insertManyDepth > 0),
  );
  patch(collection, 'updateOne', (original) =>
    wrapCollectionWrite(rec, 'updateOne', original),
  );
  patch(collection, 'updateMany', (original) =>
    wrapCollectionWrite(rec, 'updateMany', original),
  );
  patch(collection, 'replaceOne', (original) =>
    wrapCollectionWrite(rec, 'replaceOne', original),
  );
  patch(collection, 'deleteOne', (original) =>
    wrapCollectionWrite(rec, 'deleteOne', original),
  );
  patch(collection, 'deleteMany', (original) =>
    wrapCollectionWrite(rec, 'deleteMany', original),
  );
  patch(collection, 'findOneAndUpdate', (original) =>
    wrapCollectionWrite(rec, 'findOneAndUpdate', original),
  );
  patch(collection, 'findOneAndReplace', (original) =>
    wrapCollectionWrite(rec, 'findOneAndReplace', original),
  );
  patch(collection, 'findOneAndDelete', (original) =>
    wrapCollectionWrite(rec, 'findOneAndDelete', original),
  );
  patch(collection, 'rename', (original) => wrapRename(rec, original));
  patch(collection, 'drop', (original) =>
    wrapCollectionWrite(rec, 'drop', original),
  );
  patch(collection, 'aggregate', (original) =>
    wrapPipeline(rec, original, 'aggregate'),
  );
  patch(driver.Db.prototype, 'aggregate', (original) =>
    wrapPipeline(rec, original, 'db.aggregate'),
  );
  patch(driver.AggregationCursor.prototype, 'addStage', (original) =>
    wrapAddStage(rec, original),
  );
  patch(driver.MongoClient.prototype, 'bulkWrite', (original) =>
    wrapClientBulkWrite(rec, original),
  );
}

/**
 * Installs the fence on the driver the connection uses (connection.base.mongo).
 * Idempotent per Collection prototype: the same configuration returns the
 * existing handle, and a different one throws. Logs one `installed` line.
 */
export function installLegacyWriteFence(
  driver: WriteFenceDriver,
  fence: LegacyWriteFence,
  opts: WriteFenceInstallOptions = {},
): { uninstall(): void } {
  const collections = [...new Set(fence.collections)].sort();
  const signature = `${fence.mode}|${collections.join(',')}`;
  const key: object = driver.Collection.prototype;
  const existing = installations.get(key);
  if (existing !== undefined) {
    if (existing.signature !== signature) {
      throw new Error(
        'write-fence is already installed with a different configuration',
      );
    }
    return existing.handle;
  }

  const rec: Recorder = {
    mode: fence.mode,
    fenced: new Set(collections),
    root: opts.root ?? DEFAULT_ROOT,
    now: opts.now ?? Date.now,
    sink: opts.sink ?? defaultSink,
    dedupe: new WriteFenceDedupe(),
  };
  const restores: Array<() => void> = [];
  const patch: Patch = (proto, name, make) => {
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    if (descriptor === undefined || typeof descriptor.value !== 'function') {
      return;
    }
    const original = descriptor.value as AnyMethod;
    Object.defineProperty(proto, name, {
      ...descriptor,
      value: make(original),
    });
    restores.push(() => {
      Object.defineProperty(proto, name, descriptor);
    });
  };
  installWrappers(rec, driver, patch);

  let active = true;
  const handle = {
    uninstall(): void {
      if (!active) return;
      active = false;
      for (let index = restores.length - 1; index >= 0; index -= 1) {
        restores[index]();
      }
      if (installations.get(key)?.handle === handle) installations.delete(key);
    },
  };
  installations.set(key, { signature, handle });
  rec.sink(
    'log',
    `write-fence installed mode=${fence.mode} collections=${collections.join(',')}`,
  );
  return handle;
}

/**
 * Restores every installed fence. For specs only. Each uninstall deletes only
 * its own entry, which a Map iteration tolerates.
 */
export function uninstallLegacyWriteFences(): void {
  for (const installation of installations.values()) {
    installation.handle.uninstall();
  }
}

// ---- Environment contract: LEGACY_WRITE_FENCE and LEGACY_WRITE_FENCE_MODE ----

type Env = Readonly<Record<string, string | undefined>>;

type FenceMode = 'off' | 'report' | 'enforce';

const FENCE_MODES: ReadonlySet<string> = new Set<string>([
  'off',
  'report',
  'enforce',
]);
/** The collection-name shape. A name outside it is counted, never echoed. */
const COLLECTION_SHAPE = /^[a-z][a-z_]{0,39}$/;
const FENCEABLE_SCOPE =
  '(only the W1 app_config collections in src/common/migration-write-fence.ts can be fenced)';

export interface LegacyWriteFenceSettings {
  /** True when either variable has a non-blank value. */
  readonly configured: boolean;
  /**
   * The mode as the boot line shows it. `unset` and `invalid` occur only with
   * problems: a list without a mode, or a mode that is not a literal.
   */
  readonly mode: FenceMode | 'unset' | 'invalid';
  /** The fenceable collections named, sorted and distinct. */
  readonly collections: readonly string[];
  /** Refusal reasons. Empty for a valid configuration. */
  readonly problems: readonly string[];
}

/**
 * Parses LEGACY_WRITE_FENCE (a comma-separated list of W1 collection names) and
 * LEGACY_WRITE_FENCE_MODE (report, enforce or off) from the injected env only.
 * A list needs an explicit mode, so a misspelt mode variable refuses instead of
 * reporting silently. Entries are trimmed and de-duplicated, and names match
 * exactly. An entry outside the W1 list refuses; it is echoed only when it has
 * the collection-name shape, so a URI or a token is never logged.
 */
export function parseLegacyWriteFence(
  env: Env = process.env,
): LegacyWriteFenceSettings {
  const entries = [
    ...new Set(
      (env.LEGACY_WRITE_FENCE ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ''),
    ),
  ];
  const modeRaw = (env.LEGACY_WRITE_FENCE_MODE ?? '').trim();
  if (entries.length === 0 && modeRaw === '') {
    return { configured: false, mode: 'off', collections: [], problems: [] };
  }

  const fenceable = new Set<string>(FENCEABLE_COLLECTIONS);
  const collections = entries.filter((entry) => fenceable.has(entry)).sort();
  const unknown = entries.filter((entry) => !fenceable.has(entry));
  const shaped = unknown.filter((entry) => COLLECTION_SHAPE.test(entry));
  const uncounted = unknown.length - shaped.length;

  const problems: string[] = [];
  let mode: LegacyWriteFenceSettings['mode'];
  if (modeRaw === '') {
    mode = 'unset';
    problems.push(
      'LEGACY_WRITE_FENCE is set, so LEGACY_WRITE_FENCE_MODE must be set to report, enforce or off',
    );
  } else if (FENCE_MODES.has(modeRaw)) {
    mode = modeRaw as FenceMode;
  } else {
    mode = 'invalid';
    problems.push(
      'LEGACY_WRITE_FENCE_MODE must be the literal report, enforce or off (or unset)',
    );
  }
  if ((mode === 'report' || mode === 'enforce') && entries.length === 0) {
    problems.push(
      `LEGACY_WRITE_FENCE_MODE=${mode} requires LEGACY_WRITE_FENCE to name at least one collection`,
    );
  }
  const unknownParts: string[] = [];
  if (shaped.length > 0) {
    unknownParts.push(`unknown collection(s) ${shaped.join(', ')}`);
  }
  if (uncounted > 0) {
    unknownParts.push(
      uncounted === 1
        ? '1 entry that is not a collection name'
        : `${uncounted} entries that are not collection names`,
    );
  }
  if (unknownParts.length > 0) {
    problems.push(
      `LEGACY_WRITE_FENCE has ${unknownParts.join(' and ')} ${FENCEABLE_SCOPE}`,
    );
  }
  return { configured: true, mode, collections, problems };
}

/**
 * Refuses to start on a malformed fence. One error names every problem and
 * never echoes a raw value. Inert while both variables are unset.
 */
export function assertLegacyWriteFence(env: Env = process.env): void {
  const { problems } = parseLegacyWriteFence(env);
  if (problems.length > 0) {
    throw new Error(`Refusing to start: ${problems.join('; ')}.`);
  }
}

/**
 * The boot line. Undefined when unset; otherwise `write-fence mode=<m>
 * collections=<csv or none>`, with ` (invalid)` when a problem exists. It never
 * shows a raw mode value.
 */
export function describeLegacyWriteFence(
  env: Env = process.env,
): string | undefined {
  const settings = parseLegacyWriteFence(env);
  if (!settings.configured) return undefined;
  const collections =
    settings.collections.length > 0 ? settings.collections.join(',') : 'none';
  const invalid = settings.problems.length > 0 ? ' (invalid)' : '';
  return `write-fence mode=${settings.mode} collections=${collections}${invalid}`;
}

/**
 * The connection factory for MongooseModule.forRoot's connectionFactory. It
 * runs under lazyConnection, once per connection, before any model is built.
 * It refuses a malformed fence (main and worker refuse earlier, in the
 * preflight), and installs the fence on the driver the connection uses when
 * report or enforce is set. Otherwise the connection comes back untouched.
 */
export function legacyWriteFenceConnectionFactory(
  connection: Connection,
): Connection {
  assertLegacyWriteFence(process.env);
  const settings = parseLegacyWriteFence(process.env);
  if (settings.mode === 'report' || settings.mode === 'enforce') {
    installLegacyWriteFence(connection.base.mongo, {
      mode: settings.mode,
      collections: settings.collections,
    });
  }
  return connection;
}
