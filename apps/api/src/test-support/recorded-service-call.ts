import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

import type { EffectSource } from './recorded-response';

/**
 * Recorded service calls for a module with no route (#6396).
 *
 * `recordedResponses` replays HTTP. These modules answer no request, so a
 * `*.recorded.mongo.spec.ts` replays each service call instead and compares
 * the call, the return value and the step's effects (rows, warnings, driver
 * commands) with a file under `src/test-support/recorded/<module>/`.
 * `RECORD_RESPONSES=1` writes a missing file and never overwrites one.
 */

type ReplayOptions = {
  record?: boolean;
  effects?: Record<string, EffectSource>;
};

function encode(value: unknown): unknown {
  if (typeof value === 'undefined') return { $undefined: true };
  return JSON.parse(JSON.stringify(value));
}

export function recordedServiceCalls(dir: string, options: ReplayOptions = {}) {
  const record = options.record ?? process.env.RECORD_RESPONSES === '1';
  const sources = Object.entries(options.effects ?? {});
  const replayed = new Set<string>();

  const replay = async (
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    prepare?: () => Promise<void>,
  ): Promise<void> => {
    replayed.add(`${name}.json`);
    if (prepare) await prepare();
    for (const [, source] of sources) await source.begin();
    const output = await run();
    const effects: Record<string, unknown> = {};
    for (const [key, source] of sources) effects[key] = await source.end();
    const live = {
      call: encode(call),
      output: encode(output),
      effects: encode(effects),
    };
    const file = path.join(dir, `${name}.json`);
    if (!existsSync(file)) {
      if (!record) {
        throw new Error(
          `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- <this spec>`,
        );
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`, { flag: 'wx' });
      return;
    }
    const recorded = JSON.parse(readFileSync(file, 'utf8'));
    expect(live).toStrictEqual(recorded);
  };

  const unreplayed = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];

  return Object.assign(replay, { unreplayed });
}

function plain(value: unknown, ancestors = new WeakSet<object>()): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (!value || typeof value !== 'object') return value;

  // Leaves. The same ObjectId instance may appear twice in one $in, one
  // document, or two pipeline stages. That is a repeat, not a cycle.
  const bson = value as {
    _bsontype?: string;
    toHexString?: () => string;
    pattern?: string;
    options?: string;
  };
  if (bson._bsontype === 'ObjectId' && typeof bson.toHexString === 'function') {
    return { $oid: bson.toHexString() };
  }
  if (bson._bsontype === 'BSONRegExp' || bson._bsontype === 'RegExp') {
    return { $regex: bson.pattern ?? '', $options: bson.options ?? '' };
  }
  if (bson._bsontype === 'Long' || bson._bsontype === 'Timestamp') {
    return { $bson: bson._bsontype, value: String(value) };
  }

  // Ancestors of this node only. A real cycle is skipped. A second
  // occurrence of an object that is not on the path from the root is kept.
  if (ancestors.has(value)) return undefined;
  ancestors.add(value);
  try {
    const doc = value as { $__?: unknown; toObject?: () => unknown };
    // A cast sub-document. The driver stores `_doc`, not `$__` or `activePaths`.
    if (doc.$__ && typeof doc.toObject === 'function') {
      return plain(doc.toObject(), ancestors);
    }
    // Index the array. A mongoose array's own `map` walks back into the
    // document, overflows, and the listener throw fails the write.
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i += 1) {
        out.push(plain(value[i], ancestors));
      }
      return out;
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const encoded = plain(inner, ancestors);
      if (encoded !== undefined) out[key] = encoded;
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * The write or read a service sent, without the driver's session fields.
 * `lsid`, `txnNumber` and `$db` change on every run; the filter, the update
 * and the upsert flag do not. An insert drops the generated `_id`. A find
 * keeps `skip` only when it is not zero, so a find that never skipped stays
 * as the recordings that were made before skip was kept.
 */
export function summarizeMongoCommand(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  if (commandName === 'update' && Array.isArray(command.updates)) {
    return command.updates.map((entry) => {
      const row = entry as {
        q?: unknown;
        u?: unknown;
        upsert?: unknown;
        multi?: unknown;
      };
      return {
        op: 'update',
        collection: command.update,
        filter: plain(row.q),
        update: plain(row.u),
        upsert: row.upsert === true,
        multi: row.multi === true,
      };
    });
  }
  if (commandName === 'find') {
    const row: Record<string, unknown> = {
      op: 'find',
      collection: command.find,
      filter: plain(command.filter),
      limit: command.limit ?? null,
      sort: plain(command.sort ?? null),
      projection: plain(command.projection ?? null),
    };
    // A zero skip is the driver's default. Leaving it out keeps a find that
    // never skipped identical to the recordings made before skip was kept.
    if (typeof command.skip === 'number' && command.skip !== 0) {
      row.skip = command.skip;
    }
    return [row];
  }
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return command.documents.map((entry) => {
      const document = { ...(entry as Record<string, unknown>) };
      // `_id` is generated per call. The fields the service sent stay.
      delete document._id;
      return {
        op: 'insert',
        collection: command.insert,
        document: plain(document),
      };
    });
  }
  if (commandName === 'aggregate') {
    return [
      {
        op: 'aggregate',
        collection: command.aggregate,
        pipeline: plain(command.pipeline),
      },
    ];
  }
  if (commandName === 'count') {
    return [
      {
        op: 'count',
        collection: command.count,
        query: plain(command.query),
      },
    ];
  }
  if (commandName === 'listIndexes') {
    return [{ op: 'listIndexes', collection: command.listIndexes }];
  }
  if (commandName === 'createIndexes') {
    return [
      {
        op: 'createIndexes',
        collection: command.createIndexes,
        indexes: plain(command.indexes),
      },
    ];
  }
  if (commandName === 'findAndModify') {
    return [
      {
        op: 'findAndModify',
        collection: command.findAndModify,
        filter: plain(command.query),
        update: plain(command.update),
        upsert: command.upsert === true,
        new: command.new === true,
      },
    ];
  }
  if (commandName === 'delete' && Array.isArray(command.deletes)) {
    return command.deletes.map((entry) => {
      const row = entry as { q?: unknown; limit?: unknown };
      return {
        op: 'delete',
        collection: command.delete,
        filter: plain(row.q),
        limit: row.limit ?? null,
      };
    });
  }
  return [];
}

/** Nest `Logger.warn` lines during one recorded step, in call order. */
export function loggerWarningLog(): EffectSource {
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
        call.map((part) => String(part)),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}

/** Driver commands against `collections` during one recorded step. */
export function mongoCommandLog(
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
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection))
            seen.push(row);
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
