import mongoose, { Types, type Connection } from 'mongoose';

import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

/**
 * Effect sources and small helpers the admin search and category order
 * recorded specs share (#6402 Part 24). Test-only: no production file imports
 * this.
 *
 * - `commandLog` keeps the driver commands of one step on the named
 *   collections as the driver puts them on the wire, each with whether it ran
 *   in a transaction.
 * - `rowChanges` keeps the rows each named collection gained, changed or lost,
 *   read through a SECOND connection that does not monitor commands, so the
 *   harness's own whole-collection reads are never recorded as a command.
 * - `pinObjectIds` makes every id this process mints the frozen time, a fixed
 *   process part and a counter that starts at zero.
 * - `failStoreCalls` makes chosen calls of a model method fail the way a
 *   store's failure does: the answer rejects when it is awaited.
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

/** When a seeded row was stored: a fortnight before the recorded day. */
export const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');

/** Midday in Bangkok on the recorded day: the harness's frozen clock. */
export const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

/** Seeded time plus `hours`: rows that must sort in a known order. */
export const seededHoursLater = (hours: number): Date =>
  new Date(SEEDED_AT.getTime() + hours * 3_600_000);

/**
 * A fixed, synthetic id: `24` marks Part 24, then a group number and a
 * counter. Seeds use it so a recording names the same row on every run.
 */
export function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `24${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(20, '0')}`,
  );
}

/** Pins what `new Types.ObjectId()` mints; call it again to restart the counter. */
export function pinObjectIds(processUnique = [2, 4, 6, 4, 2]): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array(processUnique);
  objectId.index = 0;
}

/**
 * A step's clock is `base` plus its own number in minutes (the digits its name
 * starts with), so it is the same whatever ran before it: a run narrowed to
 * one step replays it unchanged.
 */
export function setStepClock(name: string, base: Date = STEP_BASE): void {
  const number = Number.parseInt(name, 10);
  jest.setSystemTime(
    new Date(base.getTime() + (Number.isNaN(number) ? 0 : number) * 60_000),
  );
}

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

/** What a stored or recorded text keeps: ASCII only, no run-specific database. */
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
 * One command as a recording keeps it. The shared summary drops `maxTimeMS`,
 * `hint`, `collation` and `arrayFilters` (none is set by the routes recorded
 * here), the sort of a find as an object, and whether a find-and-modify
 * removes. This keeps a sort as ordered `[key, direction]` pairs, so two keys
 * swapped changes the recording, adds `remove`, `sort` and `fields` to a
 * find-and-modify and `ordered` to a write. A command the summary does not
 * know (a `distinct`, a `getMore`) is kept as `{ op, collection }`.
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
  const pairs = (sort: unknown) =>
    sort && typeof sort === 'object'
      ? Object.entries(sort as Row).map(([key, dir]) => [key, dir])
      : null;
  return rows.map((row) => {
    if (row.op === 'find') return { ...row, sort: pairs(command.sort) };
    if (row.op === 'findAndModify') {
      return {
        ...row,
        remove: command.remove === true,
        sort: pairs(command.sort),
        fields: command.fields ?? null,
      };
    }
    if (row.op === 'update' || row.op === 'delete') {
      return { ...row, ordered: command.ordered === true };
    }
    return row;
  });
}

/**
 * Driver commands on `collections()` during one step, in the order sent, each
 * with its transaction, plus `commitTransaction` and `abortTransaction`.
 */
export function commandLog(
  connection: () => Connection,
  collections: () => readonly string[],
): EffectSource {
  const seen: Row[] = [];
  let listener:
    ((event: { commandName: string; command: Row }) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      const names = new Set(collections());
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        const wire = onTheWire(event.command);
        for (const row of summarize(event.commandName, wire)) {
          if (typeof row.collection === 'string' && names.has(row.collection)) {
            seen.push({ ...row, session: sessionOf(wire) });
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return asciiDeep(seen.splice(0));
    },
  };
}

/**
 * The rows each of `collections()` gained, changed or lost during one step,
 * read through `side` (a connection that does not monitor commands). A
 * collection with no change is left out of the answer, not out of the read.
 * `omitIdsIn()` names the collections whose NEW rows are shown without their
 * `_id`: rows an upsert inserts get their id from the server, which mints it
 * from the real clock and its own machine bytes.
 */
export function rowChanges(
  side: () => Connection,
  collections: () => readonly string[],
  omitIdsIn: () => ReadonlySet<string> = () => new Set(),
): EffectSource {
  let sources: Array<[string, EffectSource]> = [];
  return {
    async begin() {
      const omit = omitIdsIn();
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
          out[name] = changes.map((change) => ({
            op: change.op,
            row: sortedKeys(change.row),
          }));
        }
      }
      return asciiDeep(out);
    },
  };
}

type Method = (...args: unknown[]) => unknown;

/**
 * The listed calls (1 is the first) of `target[method]` fail with a store
 * error; every other call runs. The failure is a REJECTED answer, as a store's
 * is, never a throw at the call: a throw at the call goes past a `.catch()`
 * chained on a directly awaited write, so a mutant that swallows the error
 * there would pass every step (#6812, Medium 3).
 *
 * - `'promise'`: the method returns a promise already (`create`,
 *   `bulkWrite`): the failing call returns a rejected one and sends nothing.
 * - `'query'`: the method returns a Mongoose query (`find`, `findById`,
 *   `findByIdAndUpdate`, `findByIdAndDelete`), which the code may chain
 *   (`.sort()`, `.lean()`, `.exec()`): the failing call returns that query
 *   with its `exec` replaced, so the chain still works and the failure comes
 *   when the answer is awaited. The query is built and never run, so no
 *   command is sent.
 */
export function failStoreCalls(
  target: object,
  method: string,
  failing: number[],
  kind: 'promise' | 'query',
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
    if (kind === 'promise') return Promise.reject(new Error('mongo down'));
    const query = original.apply(this, args) as {
      exec: () => Promise<unknown>;
    };
    query.exec = () => Promise.reject(new Error('mongo down'));
    return query;
  });
}

/**
 * Runs `competitor` once, right before the first call of `target[method]`: the
 * seam between what a route read and what it writes. The competitor writes
 * through the unmonitored second connection, so its row changes belong to the
 * step as they would in production, and its commands do not.
 */
export async function atTheSeam(
  target: object,
  method: string,
  competitor: () => Promise<unknown>,
  go: () => Promise<void>,
): Promise<void> {
  const record = target as Record<string, Method>;
  const original = record[method];
  let fired = false;
  const spy = jest.spyOn(record, method).mockImplementation(async function (
    this: unknown,
    ...args: unknown[]
  ) {
    if (!fired) {
      fired = true;
      await competitor();
    }
    return original.apply(this, args);
  });
  try {
    await go();
  } finally {
    spy.mockRestore();
  }
}

/** A step's run, wrapped: how a spy is put in place for it and taken out. */
export type Around = (go: () => Promise<void>) => Promise<void>;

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

/** A step: its name, its request and what is particular to it. */
export type StepOf<Opts> = [string, RecordedRequest, Opts?];

/** A step list whose names start with consecutive numbers from `start`. */
export function numberedSteps<Opts>(
  start: number,
  list: Array<StepOf<Opts>>,
): Array<StepOf<Opts>> {
  return list.map(([name, request, opts], index): StepOf<Opts> => [
    `${start + index}-${name}`,
    request,
    opts,
  ]);
}

/** The row without these keys (a key set to `undefined` would be stored). */
export function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * The body without the keys set to `undefined`. A recording keeps JSON, which
 * has no such key, and the replay compares the request it sent with it.
 */
export function defined(body: Row): Row {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined),
  );
}

/** Every step name starts with a number of its own: it is the step's clock. */
export function assertUniqueNumbers(names: string[]): void {
  const seen = new Map<number, string>();
  for (const name of names) {
    const number = Number.parseInt(name, 10);
    const other = seen.get(number);
    if (other !== undefined) {
      throw new Error(`Steps share the number ${number}: ${other}, ${name}`);
    }
    seen.set(number, name);
  }
}
