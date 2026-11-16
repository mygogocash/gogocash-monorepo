import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { PLAY_INTEGRITY_CHALLENGE_COLLECTION } from './schemas/play-integrity-challenge.schema';
import { PLAY_INTEGRITY_VERDICT_COLLECTION } from './schemas/play-integrity-verdict.schema';

/** 32 0x61 bytes. Issue's nonce is this buffer, so a replay mints the same one. */
const RECORDED_NONCE_BYTES = Buffer.alloc(32, 0x61);

const COLLECTIONS = [
  PLAY_INTEGRITY_CHALLENGE_COLLECTION,
  PLAY_INTEGRITY_VERDICT_COLLECTION,
] as const;

/**
 * `randomBytes(32)` becomes the fixed nonce. Every other size stays the real
 * generator, so ObjectId's process-unique bytes are untouched.
 * The service reads `randomBytes` off the module on each call.
 */
export function installRecordedNonce(): () => void {
  const crypto = require('node:crypto') as typeof import('node:crypto');
  const actual = crypto.randomBytes;
  const spy = jest.spyOn(crypto, 'randomBytes').mockImplementation(((
    size: number,
    callback?: unknown,
  ) => {
    if (size === 32 && typeof callback !== 'function') {
      return Buffer.from(RECORDED_NONCE_BYTES);
    }
    return actual.call(crypto, size as never, callback as never);
  }) as typeof crypto.randomBytes);
  return () => spy.mockRestore();
}

function noopEffect(): EffectSource {
  return { begin() {}, end: () => [] };
}

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON. A generated `_id` is dropped by the caller, not here. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (typeof value === 'bigint') return { $bigint: value.toString() };
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toString?: () => string };
    if (bson._bsontype === 'Long' || bson._bsontype === 'Timestamp') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (inner === undefined) continue;
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

function summarize(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return [
      {
        op: 'insert',
        collection: command.insert,
        documents: command.documents.map((document) => {
          const copy = plain(document);
          if (copy && typeof copy === 'object' && !Array.isArray(copy)) {
            delete (copy as { _id?: unknown })._id;
          }
          return copy;
        }),
      },
    ];
  }
  return summarizeMongoCommand(commandName, command);
}

/**
 * Row diffs and driver commands for one step. The snapshot reads run while
 * the listener is off, so they are not part of the command list. Insert
 * documents drop the generated `_id`. `lsid`, `txnNumber` and `$db` never
 * get copied.
 */
export function playIntegrityTrace(connection: () => Connection): EffectSource {
  let challengeRows: EffectSource = noopEffect();
  let verdictRows: EffectSource = noopEffect();
  let stop = (): unknown[] => [];

  return {
    async begin() {
      challengeRows = changedRowsIn(connection, COLLECTIONS[0], {
        omitInsertedId: true,
      });
      verdictRows = changedRowsIn(connection, COLLECTIONS[1], {
        omitInsertedId: true,
      });
      try {
        await challengeRows.begin();
        await verdictRows.begin();
      } catch {
        challengeRows = noopEffect();
        verdictRows = noopEffect();
      }
      const seen: unknown[] = [];
      const names = new Set<string>(COLLECTIONS);
      const client = connection().getClient();
      const listener = (event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => {
        for (const row of summarize(event.commandName, event.command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
      };
      client.on('commandStarted', listener);
      stop = () => {
        client.off('commandStarted', listener);
        return seen.splice(0);
      };
    },
    async end() {
      const commands = stop();
      let challenges: unknown = 'unreadable';
      let verdicts: unknown = 'unreadable';
      try {
        challenges = await challengeRows.end();
        verdicts = await verdictRows.end();
      } catch {
        challenges = 'unreadable';
        verdicts = 'unreadable';
      }
      return { commands, challenges, verdicts };
    },
  };
}

/** Nest logger lines for one step. Objects stay objects so the JSON keeps them. */
export function loggerLines(method: 'log' | 'warn' | 'error'): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, method)
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) =>
          part !== null && typeof part === 'object' ? part : String(part),
        ),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
}
