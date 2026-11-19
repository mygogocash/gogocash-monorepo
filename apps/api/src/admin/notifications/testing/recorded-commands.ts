import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';

/**
 * Effect sources for the notifications recordings (#6402 Part 5).
 *
 * `mongoCommandLog` (test-support) lists commands in the order the driver
 * starts them. A route that sends several reads at once has no such order:
 * each read waits for a pooled connection, so two runs can start the same
 * five finds in a different order. `commandLog` records the SAME commands as
 * whole texts, sorted, so a replay compares what was sent and never when.
 * It also keeps what `summarizeMongoCommand` drops (options such as
 * `ordered: false` and key order), so a move behind the data-access layer is
 * held to today's command byte for byte.
 */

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
 * The commands a step sent to `collections`, as sorted texts. The names are
 * read when the step begins, because a model's collection name is known only
 * once the app has booted. A command is matched by its own target (`find:
 * 'withdraws'`), so a `getMore` or a session command is never listed.
 * `end` waits until every listed command has finished and none has started
 * for a moment, so a read that is still running when a failed sibling has
 * already ended the request is counted too.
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
 * The `Logger` lines of one step, per level. `loggerWarningLog` (test-support)
 * sees `warn` only, and this inbox reports a failed bucket with `error`.
 */
export function loggedLines(
  levels: ReadonlyArray<'error' | 'warn'>,
): EffectSource {
  let spies: jest.SpyInstance[] = [];
  let lines: Array<{ level: string; message: string }> = [];
  const restore = () => {
    for (const spy of spies) spy.mockRestore();
    spies = [];
  };
  return {
    begin() {
      restore();
      lines = [];
      spies = levels.map((level) =>
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((...args: unknown[]) => {
            lines.push({ level, message: String(args[0]) });
          }),
      );
    },
    end() {
      restore();
      return lines.splice(0);
    },
  };
}
