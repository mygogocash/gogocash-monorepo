import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';
import { map, type Observable } from 'rxjs';

import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

/**
 * What the three #6402 Part 20 recorded specs share (membership,
 * subscriptions and credit scores): effect sources, a fixed id source, another
 * caller for one step, a store failure that is a real refusal of the server,
 * and spies that fail or interrupt the call of a model method. Test-only: no
 * production file imports this.
 *
 * - `commandLog` keeps the driver commands of one step on the named
 *   collections as the driver puts them on the wire, each with whether it ran
 *   in a transaction, plus every commit and abort. `maxTimeMS` is kept (the
 *   shared summary drops it, and these routes set it).
 * - `rowChanges` keeps the rows each named collection gained, changed or lost,
 *   read through a SECOND connection that does not monitor commands.
 * - `pinObjectIds` makes every id this process mints the frozen time, a fixed
 *   process part and a counter that starts at zero.
 */
export type Row = Record<string, unknown>;

/**
 * The head-office Super Admin every request of these specs comes from. The
 * guard is replaced, so this is what a route reads from `req.user`; the
 * address cannot resolve.
 */
export const RECORDING_ADMIN: Row = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

/** What a recorded text keeps: ASCII only, no run-specific database. */
function asciiOnly(text: string): string {
  return text
    .replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>')
    .replace(
      /[^\t\n\r -~]/g,
      (ch) =>
        `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
}

/**
 * A fixed, synthetic id: `20` marks Part 20, then a group number and a counter.
 * Seeds use it so a recording names the same row on every run.
 */
export function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `20${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(20, '0')}`,
  );
}

/**
 * A fixed id whose own time is `at`, for a row stored without a `createdAt`
 * (the credit score history reads the opening month from the id then).
 */
export function idAt(at: Date, n: number): Types.ObjectId {
  const seconds = Math.floor(at.getTime() / 1000);
  return new Types.ObjectId(
    `${seconds.toString(16).padStart(8, '0')}0000000000${n
      .toString(16)
      .padStart(6, '0')}`,
  );
}

/** Pins what `new Types.ObjectId()` mints; call it again to restart the counter. */
export function pinObjectIds(processUnique = [2, 0, 6, 4, 2]): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array(processUnique);
  objectId.index = 0;
}

/**
 * The command as the driver puts it on the wire. The monitoring event holds
 * the objects Mongoose built; BSON keeps what is sent, and an `undefined`
 * value becomes `null` as the driver serializes it.
 */
function onTheWire(command: Row): Row {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(
    BSON.serialize(command, { ignoreUndefined: false }),
  ) as Row;
}

function sessionOf(command: Row): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/** Keys in sorted order, so a stored document's field order never shows. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], sortedKeys);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const out: Row = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = sortedKeys((value as Row)[key]);
    }
    return out;
  }
  return value;
}

/** Text outside printable ASCII, written as code points, in every string. */
function asciiDeep(value: unknown): unknown {
  if (typeof value === 'string') return asciiOnly(value);
  if (Array.isArray(value)) return Array.from(value as unknown[], asciiDeep);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[asciiOnly(key)] = asciiDeep(inner);
    }
    return out;
  }
  return value;
}

/**
 * An instant a command carries that depends on the server's time zone, and the
 * field it is the bound of (`createdAt`: `{ createdAt: { $gte: <instant> } }`).
 */
export type ZoneMarker = { label: string; at: () => Date; field: string };

/**
 * A Date that equals a marker's instant, as the bound of the marker's field,
 * becomes the marker's label, so a recording of a command that carries "the
 * start of the server's local month" is the same in every zone. The field
 * matters: Bangkok's month start is the same instant as the local one in
 * Bangkok alone, and a recording must not bake in that coincidence. Any other
 * Date is kept as it is.
 */
function marked(
  value: unknown,
  markers: readonly ZoneMarker[],
  path: readonly string[] = [],
): unknown {
  if (value instanceof Date) {
    const field = path[path.length - 2];
    const hit = markers.find(
      (m) => m.field === field && m.at().getTime() === value.getTime(),
    );
    return hit ? `<${hit.label}>` : value;
  }
  if (Array.isArray(value)) {
    return Array.from(value as unknown[], (item) =>
      marked(item, markers, path),
    );
  }
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = marked(inner, markers, [...path, key]);
    }
    return out;
  }
  return value;
}

function textOf(value: unknown): string {
  return value &&
    typeof value === 'object' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
    ? (value as { toHexString(): string }).toHexString()
    : JSON.stringify(value);
}

/**
 * A `$in` list is a set, and the code under record often builds one from the
 * rows of a `$group`, whose order the server does not promise. Every `$in` in
 * a command is kept in a fixed order (by the text of its values), so a
 * recording never pins an order no one chose.
 */
function setsInOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(setsInOrder);
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype || value instanceof Date) {
      return value;
    }
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] =
        key === '$in' && Array.isArray(inner)
          ? inner
              .map(setsInOrder)
              .sort((a, b) => (textOf(a) < textOf(b) ? -1 : 1))
          : setsInOrder(inner);
    }
    return out;
  }
  return value;
}

function pairs(sort: unknown): unknown {
  return sort && typeof sort === 'object'
    ? Object.entries(sort as Row).map(([key, dir]) => [key, dir])
    : null;
}

/**
 * One command as a recording keeps it. The shared summary drops `maxTimeMS`,
 * `hint`, `collation` and `arrayFilters`; `maxTimeMS` is set by these routes,
 * so it is kept here, and none of the others is set. A sort is kept as ordered
 * `[key, direction]` pairs, so two keys swapped changes the recording. A
 * `findAndModify` keeps its sort and its projection too. A command the summary
 * does not know (a `distinct`, a `getMore`) is kept as `{ op, collection }`.
 */
function summarize(commandName: string, command: Row): Row[] {
  const rows = summarizeMongoCommand(commandName, command) as Row[];
  if (rows.length === 0) {
    const named =
      commandName === 'getMore' ? command.collection : command[commandName];
    return typeof named === 'string'
      ? [{ op: commandName, collection: named }]
      : [];
  }
  return rows.map((row) => {
    const out: Row = { ...row };
    if (row.op === 'find') out.sort = pairs(command.sort);
    if (row.op === 'findAndModify') {
      out.sort = pairs(command.sort);
      out.fields = command.fields ?? null;
    }
    if (typeof command.maxTimeMS === 'number') {
      out.maxTimeMS = command.maxTimeMS;
    }
    return out;
  });
}

/** A read that goes out as one command and changes nothing. */
const READS = new Set(['find', 'aggregate', 'count']);

/**
 * A step has settled when no command is in flight and none started or ended
 * for this long. Real time, not the frozen date: only `Date` is faked.
 */
const SETTLE_QUIET_MS = 25;
const SETTLE_GIVE_UP_MS = 5_000;

type Activity = { inFlight: number; lastEvent: number };

/**
 * Waits for the work a step leaves running after its answer. A failure in one
 * of several reads started together answers at once, while a sibling read goes
 * on to its `populate` reads; whether those commands had been sent when the
 * answer came back is a race, so the commands of a step are read only after
 * the store has been quiet.
 */
async function settled(activity: Activity): Promise<void> {
  const giveUp = performance.now() + SETTLE_GIVE_UP_MS;
  while (performance.now() < giveUp) {
    if (
      activity.inFlight <= 0 &&
      performance.now() - activity.lastEvent >= SETTLE_QUIET_MS
    ) {
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(
    `A command was still in flight ${SETTLE_GIVE_UP_MS} ms after the answer`,
  );
}

/**
 * Driver commands on `collections()` during one step, in the order sent, each
 * with its transaction, plus `commitTransaction` and `abortTransaction`.
 *
 * The code under record often starts reads together (`Promise.all`), so the
 * order they leave the process in is not a contract and is not recorded: each
 * run of consecutive reads outside a transaction is put in a fixed order (its
 * collection, then its text). Writes and every command of a transaction keep
 * the order they were sent in.
 */
export function commandLog(
  connection: () => Connection,
  collections: () => readonly string[],
  options: {
    markers?: readonly ZoneMarker[];
    /** A command that is the harness's own, never the code under record. */
    skip?: (row: Row) => boolean;
  } = {},
): EffectSource {
  const seen: Row[] = [];
  const activity: Activity = { inFlight: 0, lastEvent: 0 };
  let listener:
    ((event: { commandName: string; command: Row }) => void) | undefined;
  let finished: (() => void) | undefined;
  const client = () => connection().getClient();
  const markers = options.markers ?? [];
  const detach = () => {
    if (listener) client().off('commandStarted', listener);
    if (finished) {
      client().off('commandSucceeded', finished);
      client().off('commandFailed', finished);
    }
    listener = undefined;
    finished = undefined;
  };
  return {
    begin() {
      seen.length = 0;
      detach();
      activity.inFlight = 0;
      activity.lastEvent = performance.now();
      const names = new Set(collections());
      finished = () => {
        activity.inFlight = Math.max(0, activity.inFlight - 1);
        activity.lastEvent = performance.now();
      };
      listener = (event) => {
        activity.inFlight += 1;
        activity.lastEvent = performance.now();
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        const wire = setsInOrder(
          marked(onTheWire(event.command), markers),
        ) as Row;
        for (const row of summarize(event.commandName, wire)) {
          if (options.skip?.(row)) continue;
          if (typeof row.collection === 'string' && names.has(row.collection)) {
            seen.push({ ...row, session: sessionOf(wire) });
          }
        }
      };
      client().on('commandStarted', listener);
      client().on('commandSucceeded', finished);
      client().on('commandFailed', finished);
    },
    async end() {
      await settled(activity);
      detach();
      const taken = seen.splice(0);
      const isRead = (row: Row) =>
        READS.has(String(row.op)) && row.session === 'no transaction';
      const out: Row[] = [];
      for (let i = 0; i < taken.length;) {
        if (!isRead(taken[i])) {
          out.push(taken[i]);
          i += 1;
          continue;
        }
        let j = i;
        while (j < taken.length && isRead(taken[j])) j += 1;
        const key = (row: Row) =>
          `${String(row.collection)}\u0000${JSON.stringify(row)}`;
        out.push(
          ...taken.slice(i, j).sort((a, b) => (key(a) < key(b) ? -1 : 1)),
        );
        i = j;
      }
      return asciiDeep(out);
    },
  };
}

/** What the server's own clock (`$$NOW`) wrote, which no frozen clock moves. */
const SERVER_CLOCK = '<the clock of the server that wrote it>';
const SERVER_CLOCK_WINDOW_MS = 10 * 60 * 1000;

/** The real time now: jest's fake timers leave `performance` alone. */
function realNow(): number {
  return performance.timeOrigin + performance.now();
}

function withoutServerClock(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutServerClock);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    const stamp = (value as { $date?: unknown }).$date;
    if (keys.length === 1 && keys[0] === '$date' && typeof stamp === 'string') {
      return Math.abs(Date.parse(stamp) - realNow()) < SERVER_CLOCK_WINDOW_MS
        ? SERVER_CLOCK
        : value;
    }
    const out: Row = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = withoutServerClock(inner);
    }
    return out;
  }
  return value;
}

/** Objects a route builds from a `$group`, whose key order is not promised. */
const GROUP_BUILT = new Set(['by_status', 'counts']);

function inRecordedForm(value: unknown, key?: string): unknown {
  if (value instanceof Date) {
    return Math.abs(value.getTime() - realNow()) < SERVER_CLOCK_WINDOW_MS
      ? SERVER_CLOCK
      : value;
  }
  if (Array.isArray(value)) return value.map((item) => inRecordedForm(item));
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const entries = Object.entries(value as Row);
    if (key !== undefined && GROUP_BUILT.has(key)) {
      entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    }
    return Object.fromEntries(
      entries.map(([k, v]) => [k, inRecordedForm(v, k)]),
    );
  }
  return value;
}

/**
 * Two things in an answer no frozen JavaScript clock and no seed can fix, put
 * in a fixed form for the recording and nothing else (a test-only provider of
 * the recorded modules, never of the app):
 * - a time within ten minutes of the REAL clock can only be the server's own
 *   `$$NOW` (a tier change that moves a member stamps it), so it is written as
 *   a marker; every seeded and frozen date is days away;
 * - an object a route builds from a `$group` (`by_status`, `counts`) comes in
 *   the order the server happened to group in, so its keys are put in order.
 */
@Injectable()
export class RecordedAnswerInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(map((body: unknown) => inRecordedForm(body)));
  }
}

/**
 * The rows each of `collections()` gained, changed or lost during one step,
 * read through `side` (a connection that does not monitor commands). A
 * collection with no change is left out of the answer, not out of the read.
 * With `serverClock`, a stored time within ten minutes of the REAL clock is
 * recorded as a marker: it can only have come from the server's `$$NOW`, which
 * the frozen clock does not reach (every seeded and frozen date is days away).
 */
export function rowChanges(
  side: () => Connection,
  collections: () => readonly string[],
  options: {
    serverClock?: boolean;
    /** Collections whose inserted rows get their `_id` from the server. */
    omitInsertedId?: () => readonly string[];
  } = {},
): EffectSource {
  let sources: Array<[string, EffectSource]> = [];
  return {
    async begin() {
      const omit = new Set(options.omitInsertedId?.() ?? []);
      sources = collections().map((name) => [
        name,
        changedRowsIn(side, name, { omitInsertedId: omit.has(name) }),
      ]);
      for (const [, source] of sources) await source.begin();
    },
    async end() {
      const out: Row = {};
      for (const [name, source] of sources) {
        const changes = (await source.end()) as Array<{
          op: string;
          row: Row;
        }>;
        if (changes.length > 0) {
          out[name] = changes.map((change) => {
            const row = sortedKeys(change.row);
            return {
              op: change.op,
              row: options.serverClock ? withoutServerClock(row) : row,
            };
          });
        }
      }
      return asciiDeep(out);
    },
  };
}

/**
 * Every collection a step may change is emptied and filled again before the
 * step, so a step never starts from what an earlier one left. Rows go in
 * through a connection that does not monitor commands.
 */
export async function replaceRows(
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

export type Around = (go: () => Promise<void>) => Promise<void>;

/** The caller changes for `run`: the change is undone after, even on a throw. */
export async function asCaller<T>(
  caller: Row,
  change: Row,
  run: () => Promise<T>,
): Promise<T> {
  const saved = { ...caller };
  Object.assign(caller, change);
  try {
    return await run();
  } finally {
    for (const key of Object.keys(caller)) delete caller[key];
    Object.assign(caller, saved);
  }
}

/**
 * A step's clock is `base` plus its own number in minutes (the digits its name
 * starts with), so it is the same whatever ran before it: a run narrowed to
 * one step replays it unchanged.
 */
export function setStepClock(name: string, base: Date): void {
  const number = Number.parseInt(name, 10);
  jest.setSystemTime(
    new Date(base.getTime() + (Number.isNaN(number) ? 0 : number) * 60_000),
  );
}

type Method = (...args: unknown[]) => unknown;

/**
 * The listed calls (1 is the first) of `target[method]` fail with a store
 * error; every other call runs. The failure is a rejected promise, as a
 * store's is, so use it on a method whose answer the code awaits as it is
 * (`create`, `startSession`). A method that returns a query the code chains on
 * (`.session().lean().exec()`) needs `failWhenRun` instead.
 */
export function failCalls(
  target: object,
  method: string,
  failing: number[],
  error: () => unknown = () => new Error('mongo down'),
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    if (!failing.includes(calls)) return original.apply(this, args);
    return Promise.reject(error());
  });
}

/**
 * Fails the query a model method builds when it RUNS, not when it is called:
 * the call returns the real query, whose `exec` (and `then`) rejects. Use it
 * where the code chains on the query before awaiting it (`.lean().exec()`).
 */
export function failWhenRun(
  target: object,
  method: string,
  failing: number[],
  error: () => unknown = () => new Error('mongo down'),
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let calls = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    calls += 1;
    const query = original.apply(this, args) as {
      exec?: () => Promise<unknown>;
      then?: unknown;
    };
    if (!failing.includes(calls)) return query;
    query.exec = () => Promise.reject(error());
    query.then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.reject(error()).then(resolve, reject);
    return query;
  });
}

/**
 * The listed calls of `target[method]` answer `value` when the query RUNS, and
 * send no command: a stand-in for an answer the store cannot give inside a
 * transaction (a row that vanished after the read, a delete that matched
 * nothing). The step that uses it says so in its name; the PR names them all.
 */
export function answerWhenRun(
  target: object,
  method: string,
  calls: number[],
  value: unknown,
): jest.SpyInstance {
  const record = target as Record<string, Method>;
  const original = record[method];
  let count = 0;
  return jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    count += 1;
    const query = original.apply(this, args) as {
      exec?: () => Promise<unknown>;
      then?: unknown;
    };
    if (!calls.includes(count)) return query;
    query.exec = () => Promise.resolve(value);
    query.then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.resolve(value).then(resolve, reject);
    return query;
  });
}

/**
 * Runs `competitor` once, right before the FIRST run of a query built by
 * `target[method]`: the seam between what a route read and what it writes. The
 * query is the real one and its `exec` is wrapped, so a route that chains
 * `.exec()` meets the competitor exactly there. The competitor's own commands
 * and row changes belong to the step, as they would in production.
 */
export async function beforeRun(
  target: object,
  method: string,
  competitor: () => Promise<unknown>,
  go: () => Promise<void>,
): Promise<void> {
  const record = target as Record<string, Method>;
  const original = record[method];
  let fired = false;
  const spy = jest.spyOn(record, method).mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    const query = original.apply(this, args) as {
      exec: () => Promise<unknown>;
    };
    const exec = query.exec.bind(query);
    query.exec = async () => {
      if (!fired) {
        fired = true;
        await competitor();
      }
      return exec();
    };
    return query;
  });
  try {
    await go();
  } finally {
    spy.mockRestore();
  }
}

/** Runs `go` with each spy installed, and removes them after. */
export const failing =
  (...spies: Array<() => jest.SpyInstance>): Around =>
  async (go) => {
    const installed = spies.map((spy) => spy());
    try {
      await go();
    } finally {
      for (const spy of installed) spy.mockRestore();
    }
  };

/**
 * The server refuses every write to `collection` that breaks `validator`
 * (code 121, "Document failed validation"), whatever sent it: the store-side
 * failure of one write, with the command sent and the transaction aborted. It
 * is cleared after `go`, even on a throw (lesson `2026-11-17-a-collmod-
 * validator-stands-in-for-a-store-failure-in-a-route-recording`).
 */
export function refusingWrites(
  side: () => Connection,
  collection: () => string,
  validator: Row,
): Around {
  return async (go) => {
    await side().db.command({
      collMod: collection(),
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
    try {
      await go();
    } finally {
      await side().db.command({
        collMod: collection(),
        validator: {},
        validationLevel: 'off',
      });
    }
  };
}

/** Two arounds run one inside the other: `outer`, then `inner`, then the step. */
export const both =
  (outer: Around, inner: Around): Around =>
  (go) =>
    outer(() => inner(go));
