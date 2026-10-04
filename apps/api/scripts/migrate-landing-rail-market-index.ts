/**
 * One-shot index migration: landing rail identity widened from global
 * `railId` to `{ railId, market }` so a market can reuse slugs (e.g. VN
 * `trending`). The old unique index would reject that write with E11000.
 *
 * Run:
 *   npm run migrate:landing-rail-market-index
 * Reads MONGO_URI from the environment. The database name is the one in
 * that URI (preview with no path is `test`). Never hardcoded to
 * `gogocash`.
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

const COLLECTION = 'landingrailconfigs';
const OLD_INDEX_KEY = { railId: 1 } as const;
const NEW_INDEX_NAME = 'uniq_railid_market';

async function main() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('migrate-landing-rail-market-index'),
  );
  const dbName = mongoose.connection.name;
  const collection = mongoose.connection.db!.collection(COLLECTION);
  console.log(`[landing-rail-index] db=${dbName}`);

  const backfill = await collection.updateMany(
    {
      $or: [{ market: { $exists: false } }, { market: null }, { market: '' }],
    },
    { $set: { market: 'TH' } },
  );
  console.log(
    `[landing-rail-index] backfilled market=TH on ${backfill.modifiedCount} docs`,
  );

  const indexes = await collection.indexes();
  const oldIndex = indexes.find(
    (index) =>
      JSON.stringify(index.key) === JSON.stringify(OLD_INDEX_KEY) &&
      index.unique === true &&
      index.name !== NEW_INDEX_NAME,
  );
  if (oldIndex?.name) {
    await collection.dropIndex(oldIndex.name);
    console.log(`[landing-rail-index] dropped legacy index ${oldIndex.name}`);
  } else {
    console.log('[landing-rail-index] no legacy unique railId index');
  }

  await collection.createIndex(
    { railId: 1, market: 1 },
    { unique: true, name: NEW_INDEX_NAME },
  );
  console.log(`[landing-rail-index] ensured ${NEW_INDEX_NAME}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
