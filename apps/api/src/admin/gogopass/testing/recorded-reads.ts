import { Types, type Connection, type mongo } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';

/**
 * Small pieces the #6402 Part 4a recorded specs share (GoGoPass and the member
 * lookup): a fixed id, a row without some keys, one step's environment, a wait
 * for another read's command, a store failure for a chained read, and the
 * bounds (`maxTimeMS`, `hint`, `collation`) each driver command carried.
 * Test-only: no production file imports this.
 */
export type Row = Record<string, unknown>;

/**
 * A fixed, synthetic id: `4a` marks Part 4a, then a group number and a
 * counter, so a recording names the same row on every run.
 */
export function idOf(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `4a${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(20, '0')}`,
  );
}

/** The row without the named keys (a raw insert keeps a key whose value is `undefined`, as `null`). */
export function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/**
 * `run` sees `vars` in `process.env` (`undefined` unsets one); the values the
 * process had are put back after, even when `run` throws. The routes read
 * their switches at each call, so one step can change them.
 */
export async function withEnv<T>(
  vars: Record<string, string | undefined>,
  run: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/**
 * Resolves once a driver command naming `collection` has started on `client`.
 * Make it BEFORE the request, so the event cannot be missed; `stop` removes the
 * listener of a command that never came.
 */
export function commandStartedOn(
  client: mongo.MongoClient,
  collection: string,
): { started: Promise<void>; stop: () => void } {
  let listener:
    ((event: { commandName: string; command: Row }) => void) | undefined;
  const started = new Promise<void>((resolve) => {
    listener = (event) => {
      if (event.command[event.commandName] !== collection) return;
      client.off('commandStarted', listener!);
      resolve();
    };
    client.on('commandStarted', listener);
  });
  return { started, stop: () => client.off('commandStarted', listener!) };
}

type Method = (...args: unknown[]) => unknown;

/**
 * The listed calls (1 is the first) of `target[method]` build their query as
 * usual, but running it (`exec`, or `await`, which calls it) rejects with a
 * store error, after `before` if one is given. Every other call runs. The
 * failure comes back as a rejected promise, as a store's does, at the point
 * the code awaits the read: a `.catch()` chained after `.exec()` meets it,
 * which a throw at the call would go past. The read sends no command.
 *
 * `before` is for a read the code starts together with another one
 * (`Promise.all`): the failure waits until the other read's command has
 * started, so the other command is in the step's recording on every run.
 */
export function rejectAtExec(
  target: object,
  method: string,
  failing: number[],
  before?: () => Promise<void>,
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
    if (failing.includes(calls)) {
      built.exec = () =>
        (before ? before() : Promise.resolve()).then(() => {
          throw new Error('mongo down');
        });
    }
    return built;
  });
}

/**
 * The bounds each driver command on `collections()` carried, in the order the
 * driver sent them: `maxTimeMS`, `hint` and `collation` (`null` when the
 * command has none). The shared command log keeps the filter, the sort, the
 * projection and the limit, and drops these three; these reads set them, so a
 * move that loses one must change a recording.
 */
export function boundsLog(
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
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        seen.push({
          op: event.commandName,
          collection: target,
          maxTimeMS: event.command.maxTimeMS ?? null,
          hint: event.command.hint ?? null,
          collation: event.command.collation ?? null,
        });
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}
