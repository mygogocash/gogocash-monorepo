/**
 * Audit, and optionally remove, blank values (`''`, whitespace-only, `null`) in
 * the `users` fields production guards with UNIQUE sparse indexes: `email`,
 * `mobile`, `verified_phone_e164`, `phone`, `wallet_address` (#2812).
 *
 * A sparse index skips only MISSING fields, so one account holding a blank
 * makes every later blank write to that field fail with E11000. The code paths
 * that wrote blanks are fixed; this removes the rows they already wrote.
 *
 * DRY RUN IS THE DEFAULT and `--dry-run` beats `--apply`. A dry run is
 * read-only: it counts blanks per field, lists up to 10 `_id`s, and prints the
 * live index shape so the operator can confirm `unique: true, sparse: true`
 * on the target.
 *
 *   npm run audit:blank-unique-contacts -w apps/api
 *   npm run cleanup:blank-unique-contacts -w apps/api -- --apply --confirm-target=<hosts>/<db>
 *
 * Apply requires MONGO_URI to name its database explicitly and
 * `--confirm-target` to repeat `<hosts>/<db>` exactly (the dry run prints it).
 *
 * MUST run in-container: `MONGO_URI` is `mongodb.railway.internal` in preview
 * and production. `railway ssh` re-parses its arguments, so pass the command as
 * ONE quoted argument (WORKDIR is already `/app/apps/api`):
 *
 *   railway ssh --environment production --service gogocash-api -- 'node -r ./scripts/register-swc-runtime.cjs scripts/cleanup-blank-unique-contacts.ts'
 *
 * Idempotent: the filters match only blank values, so a re-run reports zero and
 * writes nothing. Reversible from the printed `_id`s: each field removed held a
 * blank, which identifies nobody, so the rollback (if ever wanted) is setting
 * `''` back on those ids — but that would reintroduce the bug.
 *
 * Order: run AFTER the #2812 code is deployed, or the old build can write a
 * fresh blank behind the cleanup.
 */

import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  parseBlankContactOptions,
  runBlankUniqueContactCleanup,
  type BlankContactDatabase,
} from '../src/user/blank-unique-contacts.cleanup';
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
  // Everything before the last `@` is credentials — never echoed back.
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const { apply } = parseBlankContactOptions(process.argv.slice(2));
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

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('cleanup-blank-unique-contacts'),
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
    const report = await runBlankUniqueContactCleanup(
      database as unknown as BlankContactDatabase,
      { apply },
    );
    console.log(
      JSON.stringify(
        { target: expectedTarget, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
    if (!apply) {
      console.log(
        report.totalBlank === 0
          ? 'Dry run: no blank values found. Nothing to clean.'
          : `Dry run: nothing written. To remove them: --apply --confirm-target=${expectedTarget}`,
      );
    }
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
