import { MongoClient } from 'mongodb';
import { migrateQuestTaskV2Preparation } from '../src/quest-task-engine/quest-task-index.migration';
import {
  assertQuestTaskV2MigrationApplyAllowed,
  assertQuestTaskV2MigrationTarget,
  questTaskV2MigrationExitCode,
} from '../src/quest-task-engine/quest-task-v2-migration.cli';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const apply = process.argv.includes('--apply');
  assertQuestTaskV2MigrationApplyAllowed({
    apply,
    questTaskV2Enabled: process.env.QUEST_TASK_V2_ENABLED,
  });
  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-conversion-provider-identity'),
  );
  await client.connect();
  try {
    const database = client.db();
    assertQuestTaskV2MigrationTarget({
      apply,
      confirmDatabase: argument('confirm-database'),
      databaseName: database.databaseName,
    });
    // Apply runs the same read-only preflight first and throws before any
    // write while a blocker exists.
    const report = await migrateQuestTaskV2Preparation(database, { apply });
    console.log(
      JSON.stringify(
        {
          database: database.databaseName,
          ...report,
        },
        null,
        2,
      ),
    );
    process.exitCode = questTaskV2MigrationExitCode(report);
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
