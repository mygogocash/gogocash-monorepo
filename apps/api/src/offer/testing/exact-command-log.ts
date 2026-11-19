import type { Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';

/**
 * Every driver command against `collections` during one recorded step, whole
 * and in the order the keys were sent, as a string (#6463 Part 10).
 *
 * `mongoCommandLog` summarises a command and compares objects without regard
 * to key order, and it collapses the driver's sort map. This log keeps the
 * command as the driver was handed it, so the order the keys were sent in, the
 * sort, the skip, the limit, `maxTimeMS` and every other option are pinned
 * too. Only `lsid`, `txnNumber`, `$clusterTime` and `$db` are dropped: they
 * change on every run. A `Map` (the driver's own `sort`) is read in its
 * order, an ObjectId and a date keep their type, a pattern is printed as its
 * source and flags, and an `undefined` field is kept as a marker instead of
 * vanishing. `countDocuments` is an `aggregate` on the wire.
 */
export function exactCommandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: string[] = [];
  const names = new Set(collections);
  const dropped = new Set(['lsid', 'txnNumber', '$clusterTime', '$db']);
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
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!dropped.has(key)) kept[key] = value;
        }
        seen.push(JSON.stringify(exact(kept)));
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

/**
 * A command value as JSON keeps it exactly: dates, ids, patterns and maps in
 * a tagged form, `undefined` as a marker. `transaction-command-log.ts` uses it
 * for the wire form (#6463 Part 15).
 */
export function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $flags: value.flags };
  }
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([key, inner]) => [String(key), exact(inner)]),
    );
  }
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const bson = value as {
      _bsontype?: string;
      toHexString?: () => string;
      pattern?: string;
      options?: string;
    };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype === 'BSONRegExp') {
      return { $regex: bson.pattern ?? '', $flags: bson.options ?? '' };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, exact(inner)]),
    );
  }
  return value;
}
