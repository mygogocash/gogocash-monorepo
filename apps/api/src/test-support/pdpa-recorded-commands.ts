import { Types, type Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

/**
 * Command log for the PDPA recordings. The shared summary drops `lsid`,
 * `txnNumber` and `$db`. Inserts are added here: the shared summary on main
 * does not record them, and a consent or export insert is one of the calls
 * this Part moves. A sort arrives as a Map; `Object.entries` on a Map is
 * empty, so a flipped sort would still match.
 */

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (
      boxed._bsontype === 'Long' ||
      boxed._bsontype === 'Int32' ||
      boxed._bsontype === 'Decimal128'
    ) {
      return { $bson: boxed._bsontype, value: boxed.toString?.() };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

function mapsToObjects(value: unknown, seen = new Set<object>()): unknown {
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) {
      out[String(key)] = mapsToObjects(inner, seen);
    }
    return out;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    typeof value !== 'object' ||
    value === null ||
    ArrayBuffer.isView(value)
  ) {
    return value;
  }
  if (seen.has(value)) return { $circular: true };
  seen.add(value);
  if (Array.isArray(value))
    return value.map((inner) => mapsToObjects(inner, seen));
  if ((value as { _bsontype?: string })._bsontype) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = mapsToObjects(inner, seen);
  }
  return out;
}

function summarize(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  const shared = summarizeMongoCommand(commandName, command);
  if (shared.length > 0) return shared;
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return command.documents.map((entry) => ({
      op: 'insert',
      collection: command.insert,
      document: plain(entry),
    }));
  }
  return [];
}

export function pdpaMongoCommands(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        try {
          const command = mapsToObjects(event.command) as Record<
            string,
            unknown
          >;
          for (const row of summarize(event.commandName, command)) {
            const collection = (row as { collection?: unknown }).collection;
            if (typeof collection === 'string' && names.has(collection)) {
              seen.push(row);
            }
          }
        } catch (error) {
          seen.push({
            op: 'listener-error',
            message: error instanceof Error ? error.name : 'unknown',
          });
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

/** Every id minted with no arguments is the frozen time, a fixed machine part and a counter. */
export function pinObjectIds(index = 0): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([9, 3, 9, 9, 3]);
  objectId.index = index;
}
