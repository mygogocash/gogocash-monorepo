import mongoose, { type Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';

import { exact } from './exact-command-log';

/** Fields that change on every run, or that `transaction` below states. */
const DROPPED = new Set([
  'lsid',
  'txnNumber',
  '$clusterTime',
  '$db',
  'autocommit',
  'startTransaction',
]);

/** One logged command: what went out, and in which transaction. */
export type LoggedCommand =
  | { op: 'commitTransaction' | 'abortTransaction' }
  | {
      op: string;
      collection: string;
      transaction: 'none' | 'starts' | 'in';
      command: string;
    };

/**
 * Every driver command a step sends to a collection of the step's database,
 * as the driver put it on the wire, and every commit and abort, in the order
 * they went out (#6463 Part 15).
 *
 * - **The wire form:** the command is serialized and read back with BSON, so
 *   what is kept is what the server received, not the objects Mongoose built
 *   (a cast subdocument, an `undefined` field, which goes out as `null`).
 * - **Exact:** the command is kept whole, in the order its keys were sent, as
 *   a JSON string (`exact`), so a filter, a projection, `limit`, `new`,
 *   `upsert` and every option are pinned. Only `lsid`, `txnNumber`,
 *   `$clusterTime` and `$db` are dropped: they change on every run.
 * - **The transaction:** `starts` for a command sent with `autocommit: false`
 *   and `startTransaction: true`, `in` for one sent with `autocommit: false`
 *   alone, and `none` for one sent outside a transaction. A
 *   `commitTransaction` or an `abortTransaction` is a row of its own.
 *
 * The listener is on `connection`'s client only. A spec reads rows, seeds and
 * sets validators through another client, so none of that is logged.
 */
export function transactionCommandLog(
  connection: () => Connection,
): EffectSource {
  const seen: LoggedCommand[] = [];
  type Started = {
    commandName: string;
    databaseName: string;
    command: Record<string, unknown>;
  };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        const collection = event.command[event.commandName];
        if (typeof collection !== 'string') return;
        if (event.databaseName !== connection().db?.databaseName) return;
        const { BSON } = mongoose.mongo;
        const wire = BSON.deserialize(
          BSON.serialize(event.command, { ignoreUndefined: false }),
        ) as Record<string, unknown>;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(wire)) {
          if (!DROPPED.has(key)) kept[key] = value;
        }
        seen.push({
          op: event.commandName,
          collection,
          transaction:
            wire.autocommit === false
              ? wire.startTransaction === true
                ? 'starts'
                : 'in'
              : 'none',
          command: JSON.stringify(exact(kept)),
        });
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
