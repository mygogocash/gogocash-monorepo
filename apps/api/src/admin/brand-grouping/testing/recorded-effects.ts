import mongoose, { Types, type Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

/**
 * Effect sources and small helpers the four #6402 Part 35 recorded specs share
 * (brand grouping, brand join, brand match, brand pages). Test-only: no
 * production file imports this.
 *
 * - `commandLog` keeps the driver commands of one step on the named
 *   collections as the driver puts them on the wire, each with whether it ran
 *   in a transaction, plus every commit and abort.
 * - `rowChanges` keeps the rows each named collection gained, changed or lost,
 *   read through a SECOND connection that does not monitor commands, so the
 *   harness's own whole-collection reads are never recorded as a command.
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
 * A fixed, synthetic id: `35` marks Part 35, then a group number and a counter.
 * Seeds use it so a recording names the same row on every run.
 */
export function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `35${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(20, '0')}`,
  );
}

/** Pins what `new Types.ObjectId()` mints; call it again to restart the counter. */
export function pinObjectIds(processUnique = [3, 5, 6, 4, 2]): void {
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
 * One command as a recording keeps it. The shared summary drops `maxTimeMS`,
 * `hint`, `collation` and `arrayFilters`; none of them is set by the routes
 * recorded here. A sort is kept as ordered `[key, direction]` pairs, so two
 * keys swapped changes the recording (an object compares without its order).
 * A command the summary does not know (a `distinct`, a `getMore`) is kept as
 * `{ op, collection }`.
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
    if (row.op === 'find') {
      const sort = command.sort;
      return {
        ...row,
        sort:
          sort && typeof sort === 'object'
            ? Object.entries(sort as Row).map(([key, dir]) => [key, dir])
            : null,
      };
    }
    return row;
  });
}

/**
 * Driver commands on `collections()` during one step, in the order sent, each
 * with its transaction, plus `commitTransaction` and `abortTransaction`.
 * `concurrentReads` names a collection whose `find` commands the code under
 * record starts at once (`Promise.all`): those rows are put in filter order,
 * so the order two parallel reads left the process in never shows.
 */
export function commandLog(
  connection: () => Connection,
  collections: () => readonly string[],
  options: { concurrentReads?: readonly string[] } = {},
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
        // The policy module's readiness check lists the indexes of `offers`
        // before an enforced write. That is its own check, not a call of the
        // route, and it moves with #6462.
        if (event.commandName === 'listIndexes') return;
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
      const taken = seen.splice(0);
      const parallel = new Set(options.concurrentReads ?? []);
      const out: Row[] = [];
      for (let i = 0; i < taken.length;) {
        const row = taken[i];
        if (
          row.op === 'find' &&
          typeof row.collection === 'string' &&
          parallel.has(row.collection)
        ) {
          let j = i;
          while (
            j < taken.length &&
            taken[j].op === 'find' &&
            taken[j].collection === row.collection
          ) {
            j += 1;
          }
          out.push(
            ...taken
              .slice(i, j)
              .sort((a, b) =>
                JSON.stringify(a.filter) < JSON.stringify(b.filter) ? -1 : 1,
              ),
          );
          i = j;
        } else {
          out.push(row);
          i += 1;
        }
      }
      return asciiDeep(out);
    },
  };
}

/**
 * The rows each of `collections()` gained, changed or lost during one step,
 * read through `side` (a connection that does not monitor commands). A
 * collection with no change is left out of the answer, not out of the read.
 */
export function rowChanges(
  side: () => Connection,
  collections: () => readonly string[],
): EffectSource {
  let sources: Array<[string, EffectSource]> = [];
  return {
    async begin() {
      sources = collections().map((name) => [name, changedRowsIn(side, name)]);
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
