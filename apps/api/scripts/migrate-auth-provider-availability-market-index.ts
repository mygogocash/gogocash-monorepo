/**
 * One-shot index migration (M2, SEA expansion): the auth provider availability
 * identity widened from (platform, provider) to (platform, provider, market)
 * so a market can overlay the base matrix (e.g. LINE off for VN). The old
 * unique index would reject the FIRST market row on any pair that already has
 * a base opinion, so it must be dropped before market overlays can be written.
 * Until this runs, market writes fail closed with E11000 and the base matrix
 * is untouched.
 *
 * Run:
 *   npm run migrate:auth-provider-market-index
 * Reads MONGO_URI from the environment. The collection is tiny (≤ dozens of
 * rows); both index operations complete instantly.
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

const COLLECTION = 'auth_provider_availability';
const OLD_INDEX_KEY = { platform: 1, provider: 1 } as const;
const NEW_INDEX_NAME = 'uniq_platform_provider_market';

async function main() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('migrate-auth-provider-availability-market-index'),
  );
  const collection = mongoose.connection.db!.collection(COLLECTION);

  const indexes = await collection.indexes();
  const oldIndex = indexes.find(
    (index) =>
      JSON.stringify(index.key) === JSON.stringify(OLD_INDEX_KEY) &&
      index.name !== NEW_INDEX_NAME,
  );
  if (oldIndex?.name) {
    await collection.dropIndex(oldIndex.name);
    console.log(`[availability-index] dropped legacy index ${oldIndex.name}`);
  } else {
    console.log('[availability-index] no legacy (platform, provider) index');
  }

  await collection.createIndex(
    { platform: 1, provider: 1, market: 1 },
    { unique: true, name: NEW_INDEX_NAME },
  );
  console.log(`[availability-index] ensured ${NEW_INDEX_NAME}`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
