/**
 * Audits/backfills normalized merchant-order claims. Dry-run is the default.
 * Apply requires an exact database target and reviewed dry-run receipt.
 *
 * After a verified apply, enable manual conversion intake with:
 *   CONVERSION_MERCHANT_ORDER_CLAIMS_READY=true
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  type MerchantOrderClaimMigrationDatabase,
  migrateMerchantOrderClaims,
} from '../src/quest-task-engine/merchant-order-claim.migration';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedTarget(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match || !match[2]?.trim()) {
    throw new Error('MONGO_URI must contain an explicit database name.');
  }
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  return `${hosts}/${decodeURIComponent(match[2]).trim()}`;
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
    scriptMongoAppNameOption('migrate-merchant-order-claims'),
  );
  await client.connect();
  try {
    const report = await migrateMerchantOrderClaims(
      client.db() as unknown as MerchantOrderClaimMigrationDatabase,
      { apply },
    );
    console.log(JSON.stringify({ target, ...report }, null, 2));
    if (!report.ready) process.exitCode = 1;
    if (report.ready && apply) {
      console.log(
        'Claims are ready. Enable manual conversion intake only after this receipt is approved by setting CONVERSION_MERCHANT_ORDER_CLAIMS_READY=true.',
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
