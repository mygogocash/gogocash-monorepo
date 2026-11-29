import type { Connection } from 'mongoose';

import {
  mongoCommandLog,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

const TRANSACTION = 'transaction';

/** Keep the wire filters, session membership, and outcome of each write. */
export function brandCountryCommands(connection: () => Connection) {
  return mongoCommandLog(
    connection,
    [
      'brands',
      'offers',
      'admin_activity_events',
      'policy_integrity_states',
      TRANSACTION,
    ],
    (name, command) => {
      if (name === 'abortTransaction' || name === 'commitTransaction') {
        return [{ op: name, collection: TRANSACTION }];
      }
      if (name === 'listIndexes') return [];
      if (name === 'find' && command.projection === undefined) {
        if (command.find === 'policy_integrity_states') return [];
        // changedRowsIn reads the entire collection in ascending ID order.
        const sort =
          command.sort instanceof Map
            ? Object.fromEntries(command.sort)
            : command.sort;
        if (
          command.filter &&
          Object.keys(command.filter).length === 0 &&
          sort &&
          Object.keys(sort).length === 1 &&
          (sort as { _id?: unknown })._id === 1
        )
          return [];
      }
      return summarizeMongoCommand(name, command).map((row) => ({
        ...(row as Record<string, unknown>),
        inTransaction: command.autocommit === false,
      }));
    },
  );
}
