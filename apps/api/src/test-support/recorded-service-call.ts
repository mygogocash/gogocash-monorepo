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

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (bson._bsontype === 'Long' || bson._bsontype === 'Timestamp') {
      return { $bson: bson._bsontype, value: String(value) };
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

/**
 * The write or read a service sent, without the driver's session fields.
 * `lsid`, `txnNumber` and `$db` change on every run; the filter, the update
 * and the upsert flag do not.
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
    return [
      {
        op: 'find',
        collection: command.find,
        filter: plain(command.filter),
        limit: command.limit ?? null,
        sort: plain(command.sort ?? null),
        projection: plain(command.projection ?? null),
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
