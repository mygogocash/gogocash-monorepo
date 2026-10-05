/**
 * Owner-run, expand-only creation of the 2026-09 hot-query audit indexes
 * (`points`, `favoriteoffers`, `offers`, `users.referred_by`, and the two inert
 * `conversions` declarations). See `src/common/hot-query-index.migration.ts`
 * and docs/mongo-index-baseline.md.
 *
 * DRY RUN IS THE DEFAULT: it prints the plan (collection, key, name, whether
 * it exists, approximate size) and changes nothing.
 *
 *   npm run migrate:hot-query-indexes -w apps/api
 *   npm run migrate:hot-query-indexes -w apps/api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * `createIndex` only, one index at a time, verified after each build. It
 * never drops an index. Exit code 1 on any refusal, conflict, or blocked row.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  migrateHotQueryIndexes,
  type HotQueryIndexDatabase,
} from '../src/common/hot-query-index.migration';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

const KNOWN_FLAGS = new Set(['--apply', '--dry-run']);

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  // Everything before the last `@` is credentials and is never echoed back.
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

/**
 * Every refusal happens here, before a connection is opened.
 */
export function parseHotQueryIndexArgs(
  argv: readonly string[],
  uri: string | undefined,
): { apply: boolean; target: string; database: string | null } {
  if (!uri?.trim()) throw new Error('MONGO_URI is required.');
  let confirmTarget: string | undefined;
  for (const arg of argv) {
    if (arg.startsWith('--confirm-target=')) {
      confirmTarget = arg.slice('--confirm-target='.length);
    } else if (!KNOWN_FLAGS.has(arg)) {
      throw new Error(
        `Unknown argument ${JSON.stringify(arg)}. Allowed: --apply, --dry-run, --confirm-target=<hosts>/<database>.`,
      );
    }
  }
  const apply = argv.includes('--apply');
  if (apply && argv.includes('--dry-run')) {
    throw new Error('Pass either --apply or --dry-run, not both.');
  }

  const configured = sanitizedMongoTarget(uri);
  const target = `${configured.hosts}/${configured.database ?? 'test'}`;
  if (apply && !configured.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  if (apply && confirmTarget !== target) {
    throw new Error(`Apply requires --confirm-target=${target}.`);
  }
  return { apply, target, database: configured.database };
}

async function main() {
  const uri = process.env.MONGO_URI;
  const {
    apply,
    target,
    database: expectedDatabase,
  } = parseHotQueryIndexArgs(process.argv.slice(2), uri);

  const client = new MongoClient(
    uri!,
    scriptMongoAppNameOption('migrate-hot-query-indexes'),
  );
  await client.connect();
  try {
    const database = client.db();
    if (expectedDatabase && expectedDatabase !== database.databaseName) {
      throw new Error(
        'Connected database does not match the explicit MONGO_URI database.',
      );
    }
    console.log(`Target: ${target}`);
    const report = await migrateHotQueryIndexes(
      database as unknown as HotQueryIndexDatabase,
      { apply, log: (line) => console.log(line) },
    );
    console.log(
      JSON.stringify(
        { target, database: database.databaseName, ...report },
        null,
        2,
      ),
    );
    if (
      report.indexes.some(
        (row) => row.status === 'conflict' || row.status === 'blocked',
      )
    ) {
      process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
