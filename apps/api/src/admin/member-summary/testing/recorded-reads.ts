import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

import { callLog, type EffectSource } from 'src/test-support/recorded-response';

/**
 * Helpers shared by the recorded specs of `admin/member-summary`,
 * `admin/withdrawal-detail` and `admin/lookup` (#6402 Part 4c). All three
 * routes only read, so the effects they record are the driver commands, the
 * `Logger` lines, the failures a step injected and, from the harness, the new
 * rows of the access log.
 */

export type Row = Record<string, unknown>;

/** A 24-hex id: a prefix that names the collection, then the row number. */
export function hexId(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
}

/** The row without keys set to undefined, which the raw driver stores as null. */
export function plainRow(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

// ---- steps and setups ------------------------------------------------------

/**
 * Puts one thing in place before a step (a role, a scope, a row, a failure)
 * and may return what takes it away again. The step runner of each spec runs
 * the setup, replays, and then runs what the setup returned.
 */
export type Undo = () => void | Promise<void>;
export type Setup = () => void | Undo | Promise<void | Undo>;

// ---- driver commands -------------------------------------------------------

/** Set per run by the driver, never by the code under record. */
const SESSION_FIELDS = new Set(['lsid', 'txnNumber', '$clusterTime', '$db']);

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
  // The driver hands a find's sort over as a Map, and `Object.entries` of a Map
  // is empty: without this case every sort would be recorded as `{}`. The keys
  // keep their order, which is the order of the sort.
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([key, inner]) => [String(key), typed(inner)]),
    );
  }
  if (Array.isArray(value)) return value.map(typed);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string };
    if (typeof boxed._bsontype === 'string') {
      return { $bson: boxed._bsontype, value: String(value) };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = typed(inner);
    }
    return out;
  }
  return value;
}

/** One command as one line: its name, its collection, then the whole body. */
function commandText(
  commandName: string,
  command: Record<string, unknown>,
): string {
  const body: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(command)) {
    if (!SESSION_FIELDS.has(key)) body[key] = inner;
  }
  return `${commandName} ${String(command[commandName])} ${JSON.stringify(typed(body))}`;
}

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
  requestId: number;
};

/**
 * The commands a step sent to `collections`, as sorted texts of the WHOLE
 * command (filter, projection, sort, limit, `maxTimeMS`, `hint`, pipeline).
 * The routes start several reads at once and each waits for a pooled
 * connection, so two runs can start them in a different order: sorting
 * records what was sent and never when. The names are read when the step
 * begins, because a model's collection name is known only after the boot. A
 * command is matched by its own target, so a `getMore` is never listed.
 * `end` waits until every listed command has finished and none has started
 * for a moment, so a read that is still running when a failed sibling has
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

/**
 * Resolves once every command in `wanted` has been started and has finished,
 * counted on the client's own events. Arm it in a setup, before the request,
 * and let an injected failure wait for it: the failed read then answers only
 * after its siblings have been sent, on any machine and on a cold pool, with
 * no sleep. A command that never starts ends the wait after `giveUpMs`, so a
 * mutant that stops sending one fails the step instead of hanging it.
 */
export function afterCommands(
  connection: () => Connection,
  wanted: ReadonlyArray<{ commandName: string; collection: string }>,
  giveUpMs = 4_000,
): { done: Promise<void>; stop: () => void } {
  const client = connection().getClient();
  const open = wanted.map((entry) => ({
    ...entry,
    requestId: -1,
    over: false,
  }));
  let release!: () => void;
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onStarted = (event: CommandEvent) => {
    const hit = open.find(
      (entry) =>
        entry.requestId === -1 &&
        entry.commandName === event.commandName &&
        entry.collection === event.command[event.commandName],
    );
    if (hit) hit.requestId = event.requestId;
  };
  const onDone = (event: { requestId: number }) => {
    const hit = open.find((entry) => entry.requestId === event.requestId);
    if (hit) hit.over = true;
    if (open.every((entry) => entry.over)) release();
  };
  client.on('commandStarted', onStarted);
  client.on('commandSucceeded', onDone);
  client.on('commandFailed', onDone);
  // Nothing to wait for: the failure may go at once.
  if (open.length === 0) release();
  const timer = setTimeout(release, giveUpMs);
  const stop = () => {
    clearTimeout(timer);
    client.off('commandStarted', onStarted);
    client.off('commandSucceeded', onDone);
    client.off('commandFailed', onDone);
  };
  return { done: done.finally(stop), stop };
}

// ---- Logger lines ----------------------------------------------------------

const LEVELS = ['log', 'error', 'warn', 'debug', 'verbose', 'fatal'] as const;

/** The line up to its first stack frame, so no machine path is recorded. */
function firstLine(value: unknown): string {
  return String(value).split('\n    at ')[0];
}

/**
 * Every `Logger` line of one step, from all six levels on the instances and
 * on the static `Logger`, in call order. A route that logs nothing records an
 * empty list, so a new line is a new difference.
 */
export function loggedLines(): EffectSource {
  let spies: jest.SpyInstance[] = [];
  let lines: Array<{ via: string; level: string; message: string }> = [];
  const restore = () => {
    for (const spy of spies) spy.mockRestore();
    spies = [];
  };
  return {
    begin() {
      restore();
      lines = [];
      for (const level of LEVELS) {
        for (const [via, target] of [
          ['instance', Logger.prototype],
          ['static', Logger],
        ] as const) {
          spies.push(
            jest.spyOn(target as never, level as never).mockImplementation(((
              ...args: unknown[]
            ) => {
              lines.push({ via, level, message: firstLine(args[0]) });
            }) as never),
          );
        }
      }
    },
    end() {
      restore();
      return lines.splice(0);
    },
  };
}

// ---- store failures --------------------------------------------------------

const storeDown = () => new Error('mongo down');

/**
 * The failures a step injected, recorded as an effect. An injected read never
 * reaches the driver, so its command is missing from the step's commands and
 * this list is where the recording shows which call was made to fail.
 */
export function injectedFailures(): {
  note: (entry: Row) => void;
  source: EffectSource;
} {
  const log = callLog();
  return { note: (entry) => log.record(entry), source: log.source };
}

/**
 * A model call the code chains (`find().sort().lean().exec()`,
 * `aggregate().option().exec()`) is failed on the real query: the chain still
 * works, no command is sent, and the failure arrives when the answer is
 * awaited, where a `.catch()` meets it. `wait` holds the failure back until
 * the step's other reads have gone out.
 */
export function failQueryOn(
  target: object,
  method: string,
  options: {
    /** Fail only the call that this accepts (default: the first). */
    when?: (args: unknown[]) => boolean;
    reason?: unknown;
    wait?: () => Promise<void>;
    note: () => void;
  },
): () => void {
  const original = (target as Record<string, (...args: unknown[]) => object>)[
    method
  ].bind(target);
  let armed = true;
  const spy = jest.spyOn(target as never, method as never);
  spy.mockImplementation(((...args: unknown[]) => {
    const query = original(...args);
    if (!armed || (options.when && !options.when(args))) return query;
    armed = false;
    options.note();
    (query as unknown as { exec: () => Promise<never> }).exec = async () => {
      await options.wait?.();
      throw options.reason ?? storeDown();
    };
    return query;
  }) as never);
  return () => spy.mockRestore();
}

/**
 * A call that already returns a promise (`create`) is failed with a rejected
 * promise, as a store's failure is: a `.catch()` the code chains meets it,
 * where a throw at the call would go past it.
 */
export function failPromiseOn(
  target: object,
  method: string,
  options: { reason?: unknown; note: () => void },
): () => void {
  const spy = jest.spyOn(target as never, method as never);
  spy.mockImplementationOnce((() => {
    options.note();
    return Promise.reject(options.reason ?? storeDown());
  }) as never);
  return () => spy.mockRestore();
}
