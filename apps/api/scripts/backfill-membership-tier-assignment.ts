/**
 * Guarded #353 membership assignment-boundary migration.
 *
 * Omitting --apply is a zero-write dry run. See
 * docs/quest-task-v2-rollout.md for the required rollout order and flags.
 */
import 'dotenv/config';

import {
  createDefaultMembershipTierAssignmentRuntime,
  executeMembershipTierAssignmentMigration,
  redactMongoCredentials,
} from '../src/admin/membership/membership-tier-assignment-migration';
import { createMongoMembershipTierAssignmentMigrationStore } from '../src/admin/membership/membership-tier-assignment-migration.mongo.adapter';

executeMembershipTierAssignmentMigration(
  process.argv.slice(2),
  process.env,
  createDefaultMembershipTierAssignmentRuntime(
    createMongoMembershipTierAssignmentMigrationStore,
  ),
)
  .then((result) => console.log(JSON.stringify(result, null, 2)))
  .catch((error) => {
    const message = redactMongoCredentials(
      error instanceof Error ? error.message : String(error),
    );
    console.error(
      JSON.stringify({
        issue: 353,
        operation: 'membership-tier-assignment-boundary-backfill',
        status: 'error',
        message,
      }),
    );
    process.exitCode = 1;
  });
