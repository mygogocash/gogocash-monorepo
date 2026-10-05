/**
 * One-shot index migration (#1907): the legal document singleton identity
 * widened from (singleton_key) to (singleton_key, market) so one Terms and one
 * Privacy document can exist per launch market. The old unique index rejects
 * the FIRST market variant of either type, so it must go before a variant can
 * be authored. Until this runs, variant creation fails closed with E11000 and
 * the base documents are untouched.
 *
 * The new index is created BEFORE the old one is dropped, so the collection is
 * never left without a uniqueness guarantee — the two keys differ, so they
 * coexist for the duration.
 *
 * Safe to run twice: the duplicate probe and the drop both no-op on a second
 * run, and createIndex is idempotent when the spec already matches.
 *
 * Run:
 *   node -r ./scripts/register-swc-runtime.cjs \
 *     scripts/migrate-legal-document-singleton-market-index.ts
 * Reads MONGO_URI from the environment. The collection holds a handful of
 * rows; both index operations complete instantly.
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

const COLLECTION = 'legal_documents';
const LEGACY_INDEX_KEY = { singleton_key: 1 } as const;
const LEGACY_INDEX_NAME = 'uniq_legal_document_singleton_type';
const NEW_INDEX_NAME = 'uniq_legal_document_singleton_market';

async function main() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('migrate-legal-document-singleton-market-index'),
  );
  const collection = mongoose.connection.db!.collection(COLLECTION);

  // Report collisions before touching indexes: createIndex on duplicate keys
  // aborts, and finding out after the legacy drop would leave the collection
  // with no singleton guarantee at all.
  const duplicates = await collection
    .aggregate([
      { $match: { singleton_key: { $exists: true } } },
      {
        $group: {
          _id: { singleton_key: '$singleton_key', market: '$market' },
          slugs: { $push: '$slug' },
        },
      },
      { $match: { 'slugs.1': { $exists: true } } },
    ])
    .toArray();
  if (duplicates.length > 0) {
    console.error(
      `[legal-singleton-index] refusing: duplicate (singleton_key, market) groups ${JSON.stringify(duplicates)}`,
    );
    await mongoose.disconnect();
    process.exit(1);
  }

  await collection.createIndex(
    { singleton_key: 1, market: 1 },
    {
      unique: true,
      partialFilterExpression: { singleton_key: { $exists: true } },
      name: NEW_INDEX_NAME,
    },
  );
  console.log(`[legal-singleton-index] ensured ${NEW_INDEX_NAME}`);

  const indexes = await collection.indexes();
  const legacy = indexes.find(
    (index) =>
      index.name !== NEW_INDEX_NAME &&
      (index.name === LEGACY_INDEX_NAME ||
        JSON.stringify(index.key) === JSON.stringify(LEGACY_INDEX_KEY)),
  );
  if (legacy?.name) {
    await collection.dropIndex(legacy.name);
    console.log(`[legal-singleton-index] dropped legacy index ${legacy.name}`);
  } else {
    console.log('[legal-singleton-index] no legacy (singleton_key) index');
  }

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
