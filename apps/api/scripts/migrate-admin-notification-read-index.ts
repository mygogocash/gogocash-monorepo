/**
 * #1863: moves admin notification read state from TEAM-SHARED to PER-ADMIN by
 * replacing the unique index on `item_key` alone with a compound unique index on
 * `(item_key, read_by_admin_id)`.
 *
 * Dry-run is the default and never changes records or indexes.
 *
 * Run:
 *   npm run migrate:admin-notification-read-index
 *   npm run migrate:admin-notification-read-index -- \
 *     --apply \
 *     --confirm-audit-reviewed \
 *     --confirm-target=<hosts>/<database>
 *
 * EXPECTED USER-VISIBLE EFFECT, and it is not a bug: existing rows already carry
 * a real `read_by_admin_id`, so each one migrates into that admin's personal read
 * state. Every OTHER admin therefore sees those items as unread once, because
 * under the old model they were never marked read by anyone but the first
 * clicker. The badge settles after each admin clears their own inbox.
 *
 * No document is written, deleted, or rewritten — this is an index-only change.
 * The rows themselves are already shaped correctly for the new key.
 *
 * Runtime safety net: `AdminNotificationService.onModuleInit` and mark-read
 * E11000 recovery call the same ensure helper, so a missed CLI apply cannot keep
 * returning HTTP 500 on read-all. Prefer this script for deliberate ops apply
 * and audit logging; the service path is the fail-closed fix for production.
 *
 * Rollback: drop `uniq_admin_notification_read_item_admin` and recreate
 * `uniq_admin_notification_read_item` as unique on `{ item_key: 1 }`. That
 * recreate can FAIL if two admins have since read the same item, which is
 * exactly what per-admin state allows — deduplicate to one row per item_key
 * first. Rolling back also requires reverting the schema and the controller
 * `@Roles` tier together; see the index comment on AdminNotificationReadSchema.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

const COLLECTION = 'admin_notification_reads';
const OLD_INDEX = 'uniq_admin_notification_read_item';
const NEW_INDEX = 'uniq_admin_notification_read_item_admin';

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
    scriptMongoAppNameOption('migrate-admin-notification-read-index'),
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

    const collection = database.collection(COLLECTION);
    const indexes = await collection.indexes();
    const hasOld = indexes.some((index) => index.name === OLD_INDEX);
    const hasNew = indexes.some((index) => index.name === NEW_INDEX);

    const total = await collection.countDocuments({});
    // Rows missing an admin attribution cannot take part in a per-admin key.
    // None are expected — the field is `required: true` — but a legacy row would
    // collapse every admin into one bucket, so surface it rather than assume.
    const orphaned = await collection.countDocuments({
      $or: [
        { read_by_admin_id: { $exists: false } },
        { read_by_admin_id: null },
        { read_by_admin_id: '' },
      ],
    });
    const distinctAdmins = (await collection.distinct('read_by_admin_id'))
      .length;

    console.log(`collection      : ${COLLECTION}`);
    console.log(`database        : ${database.databaseName}`);
    console.log(`documents       : ${total}`);
    console.log(`distinct admins : ${distinctAdmins}`);
    console.log(`orphaned rows   : ${orphaned}`);
    console.log(`${OLD_INDEX} present: ${hasOld}`);
    console.log(`${NEW_INDEX} present: ${hasNew}`);

    if (orphaned > 0) {
      throw new Error(
        `${orphaned} row(s) have no read_by_admin_id. Backfill or delete them before applying; a per-admin unique key cannot be built over them.`,
      );
    }

    if (!apply) {
      console.log('');
      console.log('DRY RUN — no index was changed.');
      console.log(
        hasNew
          ? `Would leave ${NEW_INDEX} in place.`
          : `Would create ${NEW_INDEX} on { item_key: 1, read_by_admin_id: 1 }, unique.`,
      );
      console.log(
        hasOld ? `Would drop ${OLD_INDEX}.` : `${OLD_INDEX} already absent.`,
      );
      return;
    }

    // Create BEFORE dropping: if the create fails, the collection still has a
    // uniqueness guarantee rather than a window with none.
    if (!hasNew) {
      await collection.createIndex(
        { item_key: 1, read_by_admin_id: 1 },
        { name: NEW_INDEX, unique: true },
      );
      console.log(`created ${NEW_INDEX}`);
    } else {
      console.log(`${NEW_INDEX} already present — nothing to create.`);
    }

    if (hasOld) {
      await collection.dropIndex(OLD_INDEX);
      console.log(`dropped ${OLD_INDEX}`);
    } else {
      console.log(`${OLD_INDEX} already absent — nothing to drop.`);
    }

    console.log('');
    console.log('APPLIED. Read state is now per-admin.');
  } finally {
    await client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
