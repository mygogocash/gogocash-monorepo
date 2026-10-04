/**
 * Audits and creates the partial unique index that serializes admin reward
 * commands. Dry-run is the default; this command never edits conversions.
 *
 * Run from the repository root:
 *   npm run migrate:reward-conversion-idempotency-index -w apps/api
 *   npm run migrate:reward-conversion-idempotency-index -w apps/api -- \
 *     --apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateRewardConversionIdempotencyIndex,
  type RewardIdempotencyIndexDatabase,
} from '../src/withdraw/reward-conversion-idempotency-index.migration';
import { REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG } from '../src/withdraw/schemas/conversion.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const apply = process.argv.includes('--apply');
  const configuredTarget = sanitizedMongoTarget(uri);
  if (apply && !configuredTarget.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  if (apply && !process.argv.includes('--confirm-audit-reviewed')) {
    throw new Error(
      'Apply requires a reviewed dry run and --confirm-audit-reviewed.',
    );
  }
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argument('confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-reward-conversion-idempotency-index'),
  );
  await client.connect();
  try {
    const database = client.db();
    if (
      configuredTarget.database &&
      configuredTarget.database !== database.databaseName
    ) {
      throw new Error(
        'Connected database does not match the explicit MONGO_URI database.',
      );
    }
    const report = await migrateRewardConversionIdempotencyIndex(
      database as unknown as RewardIdempotencyIndexDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        {
          target: expectedTarget,
          database: database.databaseName,
          ...report,
          activation: {
            readiness_flag: REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG,
            instruction:
              apply && report.ready
                ? `Verified apply completed for ${expectedTarget}. Set ${REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG}=true only in this target.`
                : `Dry-run or unready result: do not set ${REWARD_CONVERSION_IDEMPOTENCY_INDEX_READY_FLAG}.`,
          },
        },
        null,
        2,
      ),
    );
    if (!report.ready && report.index.action !== 'missing') {
      process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
