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
      'countries',
      'admin_activity_events',
      'policy_integrity_states',
      TRANSACTION,
    ],
    (name, command) => {
      if (name === 'abortTransaction' || name === 'commitTransaction') {
        return [{ op: name, collection: TRANSACTION }];
      }
      // Ignore the recorder's unprojected collection snapshots and the
      // policy readiness reads. Both take place on the monitored connection.
      if (
        name === 'listIndexes' ||
        (name === 'find' && command.projection === undefined)
      ) {
        return [];
      }
      return summarizeMongoCommand(name, command).map((row) => ({
        ...(row as Record<string, unknown>),
        inTransaction: command.autocommit === false,
      }));
    },
  );
}
