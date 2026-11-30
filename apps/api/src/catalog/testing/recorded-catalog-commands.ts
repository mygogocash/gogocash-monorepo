import { mongo, type Connection } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';

import { COLLECTION } from './recorded-catalog-rows';

const WATCHED = new Set<string>([
  ...Object.values(COLLECTION),
  'admin_regions',
  'admin_roles',
]);
const TRANSACTION_END = new Set(['commitTransaction', 'abortTransaction']);
const TRANSPORT = new Set([
  '$clusterTime',
  '$db',
  'lsid',
  'txnNumber',
  'autocommit',
  'startTransaction',
  'apiVersion',
  'apiStrict',
  'apiDeprecationErrors',
]);

export function catalogCommands(
  connection: () => Connection,
  unordered: () => boolean,
) {
  const seen: unknown[] = [];
  const client = () => connection().getClient();
  let failure: unknown;
  const record = ({ commandName, command }: mongo.CommandStartedEvent) => {
    if (TRANSACTION_END.has(commandName)) {
      seen.push({ op: commandName });
      return;
    }
    if (!WATCHED.has(command[commandName] as string)) return;
    // Round-trip before recording so undefined and regexes match the wire.
    const wire = mongo.BSON.serialize(command, { ignoreUndefined: false });
    const payload = mongo.BSON.deserialize(wire, { bsonRegExp: true });
    const argumentsOnWire = Object.fromEntries(
      Object.entries(payload).filter(([key]) => !TRANSPORT.has(key)),
    );
    // Compound sort key order is significant and object equality ignores it.
    if (argumentsOnWire.sort) {
      argumentsOnWire.sort = Object.entries(argumentsOnWire.sort);
    }
    seen.push(
      mongo.BSON.EJSON.serialize({
        op: commandName,
        inTransaction: command.autocommit === false,
        startsTransaction: command.startTransaction === true,
        ...argumentsOnWire,
      }),
    );
  };
  const capture = (event: mongo.CommandStartedEvent) => {
    try {
      record(event);
    } catch (error) {
      // A listener failure must not change the command it is observing.
      failure = error;
    }
  };
  const stop = () => client().off('commandStarted', capture);
  return {
    stop: {
      begin() {},
      end: () => {
        stop();
      },
    } satisfies EffectSource,
    commands: {
      begin() {
        stop();
        seen.length = 0;
        failure = undefined;
        client().on('commandStarted', capture);
      },
      end() {
        if (failure) throw failure;
        const entries = seen.splice(0);
        // Home and checkout send independent commands in parallel.
        return unordered()
          ? entries.sort((a, b) =>
              JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'),
            )
          : entries;
      },
    } satisfies EffectSource,
  };
}
