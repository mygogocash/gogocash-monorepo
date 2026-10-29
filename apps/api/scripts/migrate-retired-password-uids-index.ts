/**
 * #4430: audits and creates `user_retired_password_uids_v1` on users, the
 * index registration needs before it may refuse a uid kept only in
 * `retired_password_uids`. Dry run is the default and never changes indexes.
 * `UserSchema` is auto-indexed, so the index is not declared there; this
 * script is the only path that creates it. It prints a receipt: set
 * RETIRED_PASSWORD_UIDS_INDEX_READY=true on gogocash-api only after it reports
 * `ready: true` for the same target.
 *
 * Run (developer machine):
 *   npm run migrate:retired-password-uids-index -w gogocash-api
 *   npm run migrate:retired-password-uids-index -w gogocash-api -- \
 *     --apply \
 *     --confirm-target=<hosts>/<database>
 * In the API container, which has no npm:
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs \
 *     scripts/migrate-retired-password-uids-index.ts \
 *     --apply --confirm-target=<hosts>/<database>
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG,
  migrateRetiredPasswordUidsIndex,
  type RetiredPasswordUidsIndexDatabase,
} from '../src/user/retired-password-uids-index.migration';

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
  // Everything before the last `@` is credentials, never echoed back.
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
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argument('confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  const client = new MongoClient(uri);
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
    const report = await migrateRetiredPasswordUidsIndex(
      database as unknown as RetiredPasswordUidsIndexDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        {
          target: expectedTarget,
          database: database.databaseName,
          ...report,
          activation: {
            readiness_flag: RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG,
            instruction: report.ready
              ? `Index verified in ${expectedTarget}. Set ${RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG}=true on gogocash-api for this target only.`
              : `Not ready: do not set ${RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG}.`,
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
