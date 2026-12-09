/**
 * Counts the members who hold more than one active cart, and only then creates
 * the partial unique index that keeps one active cart per member (#6464, fix
 * before Part K6). Dry run by default; this command never edits a cart.
 *
 * Run from apps/api:
 *   node -r ./scripts/register-swc-runtime.cjs scripts/migrate-commerce-cart-active-index.ts
 *   node -r ./scripts/register-swc-runtime.cjs scripts/migrate-commerce-cart-active-index.ts \
 *     --apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>
 *
 * The dry run prints how many members hold more than one active cart and which
 * carts they are, and exits non-zero while any exist. Apply refuses while any
 * exist: each one must be cleaned up first (a separate, reviewed step).
 *
 * The index is not declared in `cart.schema.ts`, so no API start builds it.
 * The API runs with Mongoose `autoIndex` on, and a unique build over a
 * duplicate would fail at boot. This script is the only path that creates it.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  formatDuplicateActiveCarts,
  migrateActiveCartIndex,
  type ActiveCartIndexDatabase,
} from '../src/catalog/cart-active-index.migration';

/** At most this many members are listed; the count is always complete. */
const LISTED_MEMBERS = 50;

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
    const report = await migrateActiveCartIndex(
      database as unknown as ActiveCartIndexDatabase,
      { apply },
    );
    const { duplicates, ...summary } = report;
    console.log(
      JSON.stringify(
        {
          target: expectedTarget,
          database: database.databaseName,
          ...summary,
          duplicatesListed: duplicates.slice(0, LISTED_MEMBERS),
        },
        null,
        2,
      ),
    );
    if (duplicates.length > 0) {
      console.error(
        `\n${duplicates.length} member(s) hold more than one active cart. Clean up each one before applying:\n${formatDuplicateActiveCarts(duplicates.slice(0, LISTED_MEMBERS))}`,
      );
      process.exitCode = 1;
      return;
    }
    // A dry run that reports `missing` is information and exits 0. `conflict`
    // is not: a same-named index exists that does not enforce the rule.
    if (report.index.action === 'conflict') process.exitCode = 1;
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
