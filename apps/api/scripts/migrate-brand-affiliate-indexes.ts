/**
 * Audits then applies the Brand affiliate route/product index contract.
 * Dry-run is the default. Apply requires a reviewed audit and an exact target.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  formatBrandAffiliateIndexConflicts,
  migrateBrandAffiliateIndexes,
  type BrandAffiliateIndexDatabase,
} from '../src/brand/brand-affiliate-index.migration';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

function argument(name: string): string | undefined {
  return process.argv
    .find((value) => value.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
}

function sanitizedTarget(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match || !match[2]?.trim()) {
    throw new Error('MONGO_URI must contain an explicit database name.');
  }
  return `${match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase()}/${decodeURIComponent(match[2]).trim()}`;
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const apply = process.argv.includes('--apply');
  const target = sanitizedTarget(uri);
  if (apply && !process.argv.includes('--confirm-audit-reviewed')) {
    throw new Error('Apply requires --confirm-audit-reviewed.');
  }
  if (apply && argument('confirm-target') !== target) {
    throw new Error(`Apply requires --confirm-target=${target}.`);
  }
  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('migrate-brand-affiliate-indexes'),
  );
  await client.connect();
  try {
    const report = await migrateBrandAffiliateIndexes(
      client.db() as unknown as BrandAffiliateIndexDatabase,
      { apply },
    );
    console.log(JSON.stringify({ target, ...report }, null, 2));
    if (!report.ready) process.exitCode = 1;
    if (report.ready && apply) {
      console.log(
        'Indexes are ready. Enable Brand affiliate writes only after this receipt is approved by setting BRAND_AFFILIATE_INDEXES_READY=true.',
      );
    }
    if (report.conflicts.length > 0) {
      console.error(formatBrandAffiliateIndexConflicts(report.conflicts));
    }
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
