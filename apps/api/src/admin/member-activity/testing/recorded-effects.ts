import mongoose, { type Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';

/**
 * Effect sources and small helpers the two #6402 Part 4b recorded specs share
 * (`admin/member-activity` and `admin/universal-search`). Test-only: no
 * production file imports this.
 *
 * - `commandLog` keeps every driver command a step sent to the named
 *   collections as one text each, sorted. These routes start many reads at
 *   once (`Promise.all`), so the order they leave the process in is not the
 *   order they were written in: a replay compares WHAT was sent, never when.
 *   The text is the command as the driver puts it on the wire.
 * - `activityRows` keeps the access-log rows a step added to
 *   `admin_activity_events`, with the TTL stamp `expire_at` replaced by a
 *   marker (see its comment).
 * - `storeFailures` makes the nth call of a model method fail when it runs,
 *   and keeps a list of the calls it failed.
 */
export type Row = Record<string, unknown>;

/** Set per run by the driver, never by the code under record. */
const SESSION_FIELDS = new Set(['lsid', 'txnNumber', '$clusterTime', '$db']);

/** What a recorded text keeps: no run-specific database name. */
function scrub(text: string): string {
  return text.replace(/recorded_[a-z0-9_]+_\d+_\d+/g, '<database>');
}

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
  if (Array.isArray(value)) return value.map(typed);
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
 * the objects Mongoose built, BSON keeps what is sent, and an `undefined`
 * value becomes `null` as the driver serializes it.
 */
function onTheWire(command: Row): Row {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(
    BSON.serialize(command, { ignoreUndefined: false }),
  ) as Row;
}

/** One command as one line: its name, its collection, then the whole body. */
function commandText(commandName: string, command: Row): string {
  const body: Row = {};
  for (const [key, inner] of Object.entries(onTheWire(command))) {
    if (!SESSION_FIELDS.has(key)) body[key] = inner;
  }
  return scrub(
    `${commandName} ${String(command[commandName])} ${JSON.stringify(typed(body))}`,
  );
}

type CommandEvent = {
  commandName: string;
  command: Row;
  requestId: number;
};

/**
 * The commands a step sent to `collections()`, as sorted texts. The names are
 * read when the step begins, because a model's collection name is known only
 * once the app has booted. A command is matched by its own target (`find:
 * 'withdraws'`), so a `getMore` or a session command is never listed. `end`
 * waits until every listed command has finished and none has started for a
 * moment, so a read that is still running when a failed sibling has already
 * ended the request is counted too.
 */
export function commandLog(
  connection: () => Connection,
  collections: () => readonly string[],
): EffectSource {
  let seen: string[] = [];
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

  return {
    begin() {
      detach();
      seen = [];
      pending.clear();
      started = 0;
      const names = new Set(collections());
      onStarted = (event) => {
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        started += 1;
        pending.add(event.requestId);
        seen.push(commandText(event.commandName, event.command));
      };
      onDone = (event) => {
        pending.delete(event.requestId);
      };
      client().on('commandStarted', onStarted);
      client().on('commandSucceeded', onDone);
      client().on('commandFailed', onDone);
    },
    async end() {
      // setTimeout is real here: the harness fakes Date only.
      let quiet = 0;
      for (let tick = 0; tick < 200 && quiet < 2; tick += 1) {
        const before = started;
        await new Promise((resolve) => setTimeout(resolve, 15));
        quiet = pending.size === 0 && started === before ? quiet + 1 : 0;
      }
      detach();
      return seen.splice(0).sort();
    },
  };
}

const READ_EVENT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * The rows a step added to `admin_activity_events`, in insertion order, without
 * `_id` and `__v`.
 *
 * A read event's TTL stamp `expire_at` is the clock plus 365 days, which is
 * 15 Nov 2027 at the recorded clock. The collection's TTL index deletes such a
 * row within a minute once the real date passes that, which would make a
 * recording flake after one year (#6809). So when `expire_at` is exactly 365
 * days after `occurred_at` it is recorded as the marker `occurred_at + 365
 * days` (the rule itself stays pinned); any other value is recorded as it is.
 */
export function activityRows(connection: () => Connection): EffectSource {
  let before = new Set<string>();
  const rows = () =>
    connection()
      .collection('admin_activity_events')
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
          const occurred = copy.occurred_at;
          const expire = copy.expire_at;
          if (
            occurred instanceof Date &&
            expire instanceof Date &&
            expire.getTime() - occurred.getTime() === READ_EVENT_RETENTION_MS
          ) {
            copy.expire_at = 'occurred_at + 365 days';
          }
          return copy;
        }),
  };
}

/** A store that is down: the message the failure steps record. */
const storeDown = () => new Error('mongo down');

/** A store's own "time limit" error: its `codeName` reaches a log line. */
export const timeLimit = () =>
  Object.assign(new Error('operation exceeded time limit'), {
    codeName: 'MaxTimeMSExpired',
  });

/** Makes one query or aggregate fail when it runs, as a store that is down does. */
function failWhenRun<T extends object>(query: T, reason: unknown): T {
  (query as unknown as { exec: () => Promise<never> }).exec = () =>
    Promise.reject(reason);
  return query;
}

/**
 * Store failures for one spec. `failOn(model, method, nth)` makes the nth call
 * (1 is the first; with `matches`, counting only the calls it accepts) of
 * `model[method]` fail WHEN IT RUNS: the query is built and never sent, so the
 * step's commands lack that read, and the call is kept in `source`'s list so a
 * recording shows the failure fired. It answers a function that puts the model
 * back.
 */
export function storeFailures(connection: () => Connection) {
  const injected: unknown[] = [];
  const source: EffectSource = {
    begin: () => {
      injected.length = 0;
    },
    end: () => injected.splice(0),
  };
  const failOn = (
    model: { name: string },
    method: string,
    nth: number,
    options: {
      matches?: (args: unknown[]) => boolean;
      reason?: unknown;
    } = {},
  ): (() => void) => {
    const target = connection().model(model.name);
    const record = target as unknown as Record<
      string,
      (...args: unknown[]) => object
    >;
    const original = record[method].bind(target);
    let seen = 0;
    const spy = jest.spyOn(record, method).mockImplementation(((
      ...args: unknown[]
    ) => {
      const result = original(...args);
      if (options.matches && !options.matches(args)) return result;
      seen += 1;
      if (seen !== nth) return result;
      injected.push({
        model: model.name,
        method,
        nth,
        call: JSON.parse(JSON.stringify(args)),
      });
      return failWhenRun(result, options.reason ?? storeDown());
    }) as never);
    return () => spy.mockRestore();
  };
  return { source, failOn };
}
