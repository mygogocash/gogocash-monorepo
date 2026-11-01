/**
 * Audits/backfills normalized merchant-order claims. Dry-run is the default.
 * Apply requires an exact database target and reviewed dry-run receipt.
 *
 * Scoped line-item backfill (#4952 / #4156 follow-up):
 *   npm run migrate:merchant-order-claims -- --line-item-programmes
 * Dry-run only touches Lotus's TH (103606), Shein SEA (103889) and Big C (TH)
 * (103962) line claims. Apply still needs the confirm flags below.
 *
 * After a verified apply of the full (unscoped) audit, enable manual
 * conversion intake with:
 *   CONVERSION_MERCHANT_ORDER_CLAIMS_READY=true
 *
 * The scoped line-item pass does not attest full manual-intake readiness; it
 * only fills missing `adv_sub2_line` claims before task-v2 or a named Involve
 * account goes live for those programmes.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';
import {
  type MerchantOrderClaimMigrationDatabase,
  migrateMerchantOrderClaims,
} from '../src/quest-task-engine/merchant-order-claim.migration';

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
  const apply =
    process.argv.includes('--apply') && !process.argv.includes('--dry-run');
  const lineItemProgrammesOnly = process.argv.includes(
    '--line-item-programmes',
  );
  const target = sanitizedTarget(uri);
  if (apply && !process.argv.includes('--confirm-audit-reviewed')) {
    throw new Error('Apply requires --confirm-audit-reviewed.');
  }
  if (apply && argument('confirm-target') !== target) {
    throw new Error(`Apply requires --confirm-target=${target}.`);
  }

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const report = await migrateMerchantOrderClaims(
      client.db() as unknown as MerchantOrderClaimMigrationDatabase,
      { apply, lineItemProgrammesOnly },
    );
    console.log(JSON.stringify({ target, ...report }, null, 2));
    if (!report.ready) process.exitCode = 1;
    if (report.ready && apply && !lineItemProgrammesOnly) {
      console.log(
        'Claims are ready. Enable manual conversion intake only after this receipt is approved by setting CONVERSION_MERCHANT_ORDER_CLAIMS_READY=true.',
      );
    }
    if (report.ready && apply && lineItemProgrammesOnly) {
      console.log(
        'Line-item programme claims are ready for the three programmes. Re-run the dry-run to confirm missingClaims is 0. This scoped pass does not enable CONVERSION_MERCHANT_ORDER_CLAIMS_READY.',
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
