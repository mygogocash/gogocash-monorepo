import mongoose, { Types, type Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';

/**
 * Pieces the three #6405 Part 1 recorded specs share (`admin/transactions`,
 * `admin/money-operations` and `admin/member-merge`). Test-only: no
 * production file imports this.
 *
 * - `STEP_CLOCK` is the clock every step counts from.
 * - `fixedId` gives the seeds ids that are the same on every run.
 * - `wireCommands` keeps each driver command a step sent as one text, in the
 *   order sent, with a run of reads outside a transaction in sorted order.
 * - `newRowsVia` keeps the rows a step added to a collection, in order.
 * - `replaceRows` puts a collection back to its seed before a step.
 * - `pinPreviewTokens` makes the preview tokens a step mints the same on
 *   every run, and different from each other.
 * - `warmPool` opens the connections a step's parallel reads will use.
 * - `capturedProvider` keeps the service Nest built, and `buildIndexFence`
 *   and `forgetIndexFence` run or reset the money-operations service's own
 *   index fence outside a step.
 * - `rejectAtToArray` fails a read made on a raw driver collection.
 * - `beforeExec` lets another writer in at the seam between a route's read
 *   and its write.
 */
export type Row = Record<string, unknown>;

/**
 * 12:00 on 15/11/2099 in Bangkok: the harness's day and time, 73 years on.
 *
 * The harness freezes the clock at 15/11/2026, which is in the past by the
 * time a recording is replayed. A money-operations preview is stored with
 * `expires_at` 15 minutes after the clock, in a collection whose TTL index
 * (`ttl_expires_at`) deletes a row once the SERVER's clock is past that. So
 * with the harness's own clock the server may delete a preview between the
 * request that makes it and the read that follows, and a step would answer
 * `PREVIEW_REQUIRED` on some runs. A read-event row has the same trap a year
 * later (`expire_at`, 365 days after the clock). With the clock in 2099 no
 * row a step writes is ever due, so no server setting and no index changes.
 */
export const STEP_CLOCK = new Date('2099-11-15T05:00:00.000Z');

/**
 * A fixed, synthetic id: `6405` marks the ticket, then a group number and a
 * counter, so a recording names the same row on every run.
 */
export function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6405${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}

/** The number a step's name starts with, as text (`412` of `412-keep-...`). */
export function stepNumber(name: string): string {
  return /^\d+/.exec(name)?.[0] ?? '0';
}

/** What a recorded text keeps: ASCII only, no run-specific database name. */
function asciiOnly(text: string): string {
  return text
    .replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>')
    .replace(
      /[^\t\n\r -~]/g,
      (ch) =>
        `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
}

/** Set per run by the driver, never by the code under record. */
const RUN_FIELDS = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
  '$readPreference',
]);

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON: a Date, an ObjectId, a number and a string stay distinct. */
function typed(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return Array.from(value as unknown[], typed);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string };
    if (typeof boxed._bsontype === 'string') {
      return { $bson: boxed._bsontype, value: String(value) };
    }
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[key] = typed(inner);
    }
    return out;
  }
  return value;
}

/**
 * The command as the driver puts it on the wire: the monitoring event holds
 * the objects Mongoose built, BSON keeps what is sent (an `undefined` value
 * becomes `null`).
 */
function onTheWire(command: Row): Row {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(
    BSON.serialize(command, { ignoreUndefined: false }),
  ) as Row;
}

/**
 * One command as one line: its name, its collection, then its whole body.
 * `autocommit` and `startTransaction` stay in the body, so a line says
 * whether the command ran in a transaction and whether it opened it. Only
 * what the driver sets per run is left out: the session fields, and the
 * cluster time a transaction's first command reads after.
 */
function commandText(commandName: string, command: Row): string {
  const body: Row = {};
  for (const [key, inner] of Object.entries(onTheWire(command))) {
    if (RUN_FIELDS.has(key)) continue;
    if (key === 'readConcern' && inner && typeof inner === 'object') {
      const { afterClusterTime: _run, ...kept } = inner as Row;
      if (Object.keys(kept).length > 0) body[key] = kept;
      continue;
    }
    body[key] = inner;
  }
  return asciiOnly(
    `${commandName} ${String(command[commandName])} ${JSON.stringify(typed(body))}`,
  );
}

/** A read the code may start beside others (`Promise.all`). */
const READS = new Set(['find', 'aggregate', 'count', 'distinct']);

/**
 * The commands that may leave the process in either order: reads outside a
 * transaction, and index builds (the money-operations index fence builds two
 * collections' indexes together, one `createIndexes` per index). Each kind
 * is sorted only among its own run, so a read never trades places with an
 * index build.
 */
function parallelKindOf(commandName: string, command: Row): string | null {
  if (READS.has(commandName) && command.autocommit !== false) return 'read';
  if (commandName === 'createIndexes') return 'index';
  return null;
}

type CommandEvent = { commandName: string; command: Row; requestId: number };

export type WireCommands = EffectSource & {
  /**
   * Resolves once no command of this connection is running and none has
   * started for `ticks` ticks of 15 ms. An injected read failure waits for
   * it, so the reads started beside it are sent before the request answers.
   */
  quiet(ticks?: number): Promise<void>;
};

/**
 * The driver commands a step sent to `collections()`, each as one text
 * (`commandText`), plus every `commitTransaction` and `abortTransaction`.
 *
 * Order: as sent, except that a run of reads outside a transaction, or a run
 * of index builds, is put in sorted order (`parallelKindOf`). These routes
 * start reads together (`Promise.all`), and each waits for a pooled
 * connection, so the order such reads leave the process in is not the order
 * they were written in. A write, and anything in a transaction, keeps its
 * place.
 *
 * `end` waits until every command has finished and none has started for a
 * moment, so a read still running when a failed sibling has already ended
 * the request is in the recording on every run.
 */
export function wireCommands(
  connection: () => Connection,
  collections: () => readonly string[],
): WireCommands {
  let seen: Array<{ text: string; kind: string | null }> = [];
  const pending = new Set<number>();
  let started = 0;
  let onStarted: ((event: CommandEvent) => void) | undefined;
  let onDone: ((event: { requestId: number }) => void) | undefined;
  const client = () => connection().getClient();

  const detach = () => {
    if (onStarted) client().off('commandStarted', onStarted);
    if (onDone) {
      client().off('commandSucceeded', onDone);
      client().off('commandFailed', onDone);
    }
    onStarted = undefined;
    onDone = undefined;
  };

  // setTimeout is real here: the harness fakes Date only.
  const quiet = async (ticks = 2) => {
    let calm = 0;
    for (let tick = 0; tick < 400 && calm < ticks; tick += 1) {
      const before = started;
      await new Promise((resolve) => setTimeout(resolve, 15));
      calm = pending.size === 0 && started === before ? calm + 1 : 0;
    }
  };

  return {
    begin() {
      detach();
      seen = [];
      pending.clear();
      started = 0;
      const names = new Set(collections());
      onStarted = (event) => {
        started += 1;
        pending.add(event.requestId);
        const { commandName, command } = event;
        if (
          commandName === 'commitTransaction' ||
          commandName === 'abortTransaction'
        ) {
          seen.push({ text: commandName, kind: null });
          return;
        }
        const target = command[commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        seen.push({
          text: commandText(commandName, command),
          kind: parallelKindOf(commandName, command),
        });
      };
      onDone = (event) => {
        pending.delete(event.requestId);
      };
      client().on('commandStarted', onStarted);
      client().on('commandSucceeded', onDone);
      client().on('commandFailed', onDone);
    },
    async end() {
      await quiet();
      detach();
      const out: string[] = [];
      let run: string[] = [];
      let runKind: string | null = null;
      for (const entry of seen.splice(0)) {
        if (entry.kind !== null && entry.kind === runKind) {
          run.push(entry.text);
          continue;
        }
        out.push(...run.sort());
        run = [];
        runKind = entry.kind;
        if (entry.kind === null) out.push(entry.text);
        else run.push(entry.text);
      }
      out.push(...run.sort());
      return out;
    },
    quiet,
  };
}

/**
 * The rows a step added to `collection`, in insertion order, without `_id`
 * and `__v`: what the harness's own `newRowsIn` keeps, read through `side` (a
 * connection that does not monitor commands). The harness reads through the
 * app's connection, so its read of `admin_activity_events` would be listed
 * as a command of every step.
 */
export function newRowsVia(
  side: () => Connection,
  collection: () => string,
): EffectSource {
  let before = new Set<string>();
  const rows = () =>
    side()
      .collection(collection())
      .find({}, { sort: { $natural: 1 } })
      .toArray();
  return {
    begin: async () => {
      before = new Set((await rows()).map((row) => String(row._id)));
    },
    end: async () =>
      (await rows())
        .filter((row) => !before.has(String(row._id)))
        .map((row) => {
          const copy: Row = { ...row };
          delete copy._id;
          delete copy.__v;
          return copy;
        }),
  };
}

/**
 * Empties `collection` and inserts `rows`, through `side` (a connection that
 * does not monitor commands), so a step starts from its seed whatever ran
 * before it and the harness's own writes are never recorded as commands.
 */
export async function replaceRows(
  side: Connection,
  collection: string,
  rows: readonly Row[],
): Promise<void> {
  const target = side.collection(collection);
  await target.deleteMany({});
  if (rows.length > 0) await target.insertMany(rows.map((row) => ({ ...row })));
}

/**
 * The `n`th preview token a step mints: 32 characters of the base64url
 * alphabet, so `randomBytes(24).toString('base64url')` prints it back as it
 * is, and a reader sees at once that it is not a real token.
 */
export function previewToken(step: string, n: number): string {
  return `recorded-token-step-${stepNumber(step).padStart(4, '0')}-no-${String(n).padStart(4, '0')}`;
}

/**
 * `randomBytes(24)` (the preview token) becomes `previewToken(step, n)` for
 * the nth call since this was installed. Every other size stays the real
 * generator, so the driver's session ids are untouched. The service reads
 * `randomBytes` off the module on each call.
 */
export function pinPreviewTokens(step: string): jest.SpyInstance {
  const crypto = require('node:crypto') as typeof import('node:crypto');
  const actual = crypto.randomBytes;
  let made = 0;
  return jest.spyOn(crypto, 'randomBytes').mockImplementation(((
    size: number,
    callback?: unknown,
  ) => {
    if (size === 24 && typeof callback !== 'function') {
      made += 1;
      return Buffer.from(previewToken(step, made), 'base64url');
    }
    return actual.call(crypto, size as never, callback as never);
  }) as typeof crypto.randomBytes);
}

/**
 * Opens `connections` pooled connections before the first step. A step that
 * runs alone (`-t`) would otherwise start its parallel reads on an empty
 * pool, where one read can wait for a new connection while a failed sibling
 * has already answered.
 */
export async function warmPool(
  connection: Connection,
  connections = 24,
): Promise<void> {
  const admin = connection.db!.admin();
  await Promise.all(
    Array.from({ length: connections }, () => admin.command({ ping: 1 })),
  );
}

/**
 * A provider that keeps the instance Nest built for `token`, so a spec can
 * reach the service under record outside a request (`get`). The harness
 * exposes the HTTP server and the connection only.
 */
export function capturedProvider<T>(
  token: abstract new (...args: never[]) => T,
) {
  let instance: T | undefined;
  return {
    provider: {
      provide: Symbol(`captured ${token.name}`),
      useFactory: (built: T) => {
        instance = built;
        return built;
      },
      inject: [token],
    },
    get(): T {
      if (instance === undefined) {
        throw new Error(`${token.name} was not built: is the provider listed?`);
      }
      return instance;
    },
  };
}

/** What `AdminMoneyOperationsService` keeps about its own index fence. */
type IndexFence = {
  ensureIndexReady(): Promise<void>;
  indexSetup?: Promise<void>;
};

/**
 * Runs the money-operations service's own index fence (`ensureIndexReady`)
 * once, outside any step. Both of its collections set `autoIndex: false`, so
 * the service builds their indexes on its first preview or apply. Built here,
 * no step records those `createIndexes` commands because it happened to run
 * first, and a step run alone answers as it does in the whole file.
 */
export async function buildIndexFence(service: object): Promise<void> {
  await (service as IndexFence).ensureIndexReady();
}

/**
 * Makes the service forget that its fence was built, so the next preview or
 * apply builds it again inside the step that follows (the fence's own steps).
 * Call `buildIndexFence` after such a step.
 */
export function forgetIndexFence(service: object): void {
  (service as IndexFence).indexSetup = undefined;
}

type Method = (...args: unknown[]) => unknown;

/**
 * The listed calls (1 is the first) of `collection[method]`, a read made on
 * the raw driver collection, build their cursor as usual, but reading it
 * (`toArray`) rejects with a store error, after `before` if one is given.
 * Every other call runs. The read sends no command.
 */
export function rejectAtToArray(
  collection: object,
  method: string,
  failing: number[],
  before?: () => Promise<void>,
): jest.SpyInstance {
  const record = collection as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    const cursor = original.apply(this, args) as {
      toArray: () => Promise<unknown>;
    };
    if (failing.includes(calls)) {
      cursor.toArray = () =>
        (before ? before() : Promise.resolve()).then(() => {
          throw new Error('mongo down');
        });
    }
    return cursor;
  });
}

/**
 * The `nth` call (1 is the first) of `target[method]` builds its query as
 * usual, and `competitor` runs once right before that query does: the seam
 * between what a route read and what it writes. Use it on a call the code
 * chains (`.lean().exec()`); the kit's `atTheSeam` answers a promise, which
 * such a chain cannot continue.
 */
export function beforeExec(
  target: object,
  method: string,
  nth: number,
  competitor: () => Promise<unknown>,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    const built = original.apply(this, args) as {
      exec: () => Promise<unknown>;
    };
    if (calls === nth) {
      const run = built.exec.bind(built);
      built.exec = () => competitor().then(run);
    }
    return built;
  });
}
