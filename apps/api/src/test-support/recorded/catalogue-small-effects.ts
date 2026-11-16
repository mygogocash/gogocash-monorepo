import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

import type { EffectSource } from '../recorded-response';

/**
 * Command and warning effects for the #6397 Part 1 recordings.
 *
 * The shared `mongoCommandLog` drops a RegExp (`Object.entries` on it is
 * empty), so a brand-token `$regex` filter would be recorded as `{}`.
 * This log keeps the filter, limit, sort and projection, including
 * regular expressions and ObjectIds, and drops `lsid`, `txnNumber` and
 * `$db` by never copying them. A database name that leaks into a warning
 * or a string is masked. Concurrent finds are sorted so their arrival
 * order cannot change the file.
 */

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

const DROPPED = new Set(['$clusterTime', '$db', 'lsid', 'txnNumber']);

export function catalogueEffects(options: {
  databaseName: () => string;
  connection: () => Connection;
  collections: readonly string[];
}) {
  const names = new Set(options.collections);
  const mask = (text: string) => {
    const database = options.databaseName();
    return database ? text.split(database).join('db') : text;
  };

  const isObjectId = (value: object): value is { toHexString(): string } =>
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function';

  const plain = (value: unknown): unknown => {
    if (typeof value === 'string') return mask(value);
    if (value instanceof Date) return { $date: value.toISOString() };
    if (value instanceof RegExp) {
      return { $regex: value.source, $options: value.flags };
    }
    if (Array.isArray(value)) return value.map(plain);
    if (value instanceof Map) return plain(Object.fromEntries(value));
    if (value && typeof value === 'object') {
      const boxed = value as {
        _bsontype?: string;
        toHexString?: () => string;
        toString?: () => string;
        pattern?: string;
        options?: string;
      };
      if (isObjectId(value)) return { $oid: boxed.toHexString?.() };
      if (boxed._bsontype === 'BSONRegExp') {
        return { $regex: boxed.pattern ?? '', $options: boxed.options ?? '' };
      }
      if (
        boxed._bsontype === 'Long' ||
        boxed._bsontype === 'Int32' ||
        boxed._bsontype === 'Double' ||
        boxed._bsontype === 'Decimal128'
      ) {
        return boxed.toString?.();
      }
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        if (DROPPED.has(key)) continue;
        out[key] = plain((value as Record<string, unknown>)[key]);
      }
      return out;
    }
    return value;
  };

  const emptyFilter = (filter: unknown) =>
    filter != null &&
    typeof filter === 'object' &&
    !Array.isArray(filter) &&
    Object.keys(filter as object).length === 0;

  const warnings = (): EffectSource => {
    let spy: jest.SpyInstance | undefined;
    return {
      begin() {
        spy?.mockRestore();
        spy = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
      },
      end() {
        const lines = (spy?.mock.calls ?? []).map((call) =>
          call.map((part) => mask(String(part))),
        );
        spy?.mockRestore();
        spy = undefined;
        return lines;
      },
    };
  };

  const commands = (): EffectSource => {
    const seen: unknown[] = [];
    let listener: ((event: CommandEvent) => void) | undefined;
    const client = () => options.connection().getClient();
    return {
      begin() {
        seen.length = 0;
        if (listener) client().off('commandStarted', listener);
        listener = (event) => {
          if (event.commandName !== 'find') return;
          const command = event.command;
          const collection = command.find;
          if (typeof collection !== 'string' || !names.has(collection)) return;
          // The row-diff effect reads the whole collection (empty filter,
          // no limit). The fee read is also an empty filter, but findOne
          // sends a limit, so it stays.
          if (emptyFilter(command.filter) && command.limit == null) return;
          seen.push({
            op: 'find',
            collection,
            filter: plain(command.filter ?? null),
            limit: plain(command.limit ?? null),
            sort: plain(command.sort ?? null),
            projection: plain(command.projection ?? null),
          });
        };
        client().on('commandStarted', listener);
      },
      end() {
        if (listener) client().off('commandStarted', listener);
        listener = undefined;
        const rows = seen.splice(0);
        rows.sort((left, right) => {
          const a = JSON.stringify(left);
          const b = JSON.stringify(right);
          return a < b ? -1 : a > b ? 1 : 0;
        });
        return rows;
      },
    };
  };

  return { warnings, commands };
}
