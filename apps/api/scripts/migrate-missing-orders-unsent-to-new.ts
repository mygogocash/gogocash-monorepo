/**
 * One-time fix: move missing-conversion claims that read as Submitted but were
 * never sent to the partner back to New. The old "Assign me" set
 * `under_review` without a Submit record; see
 * src/admin/missing-orders/missing-orders.unsent-submitted.migration.ts.
 *
 * Run:
 *   npm run migrate:missing-orders-unsent-to-new:dry
 *   npm run migrate:missing-orders-unsent-to-new -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * The dry run is the default and never writes; it prints the exact
 * --confirm-target value to use.
 *
 * Record the printed `affected` list — it is the rollback set. Rolling back
 * means setting each id back to its `previous_status`. Safe to re-run: a second
 * apply finds nothing.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  moveUnsentSubmittedClaimsToNew,
  unsentSubmittedRunOptions,
  type UnsentSubmittedClaimsCollection,
} from '../src/admin/missing-orders/missing-orders.unsent-submitted.migration';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const { apply, target } = unsentSubmittedRunOptions(process.argv, uri);

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-missing-orders-unsent-to-new'),
  );
  await client.connect();
  try {
    const database = client.db();
    const report = await moveUnsentSubmittedClaimsToNew(
      database.collection(
        'missionorders',
      ) as unknown as UnsentSubmittedClaimsCollection,
      { apply },
    );
    console.log(
      JSON.stringify(
        { target, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
