/**
 * #3108 item 2 (founder decision, 30 Oct 2026, "Approve all defaults", batch
 * item 2): write the missing release receipt (`hold_release`) on orders an
 * operator released before receipts existed (#4085, 26 Oct 2026), each one
 * rebuilt from that order's own `conversion.quarantine_release` audit entry.
 * What is selected, what is written and how each write is guarded:
 * src/involve/hold-release-receipt-backfill.ts.
 *
 * Dry run is the DEFAULT and writes nothing. Both modes print the same counts
 * per case and nothing else: no conversion id, member, email or amount. The
 * apply and any production run need the founder's own go; an agent never
 * runs either.
 *
 * Run from apps/api on a developer machine:
 *   MONGO_URI='<uri>' npm run backfill:hold-release-receipts
 *   MONGO_URI='<uri>' npm run backfill:hold-release-receipts -- \
 *     --apply --confirm-target=<hosts>/<database>
 * The production image has no npm (apps/api/Dockerfile). Over railway ssh:
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/backfill-hold-release-receipts.ts
 * with the same flags and no `--` separator.
 *
 * Flags: --apply, --dry-run (wins over --apply), --confirm-target (required
 * with --apply; the dry run prints the value). Any other argument is refused.
 * Exit code 1 when a write failed or a held order carries a backfilled
 * receipt.
 */
import 'dotenv/config';
import { MongoClient } from 'mongodb';

import {
  mongoHoldReleaseBackfillStore,
  parseHoldReleaseBackfillArgs,
  runHoldReleaseBackfill,
} from '../src/involve/hold-release-receipt-backfill';

const TAG = '[backfill-hold-release-receipts]';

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

/** Driver errors can quote the whole URI; never print a password. */
function redactMongoUri(message: string, uri: string | undefined): string {
  const withoutUri = uri ? message.split(uri).join('<MONGO_URI>') : message;
  return withoutUri.replace(
    /(mongodb(?:\+srv)?:\/\/)[^\s"']*@/gi,
    '$1<redacted>@',
  );
}

async function main(): Promise<void> {
  const options = parseHoldReleaseBackfillArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const target = sanitizedMongoTarget(uri);
  const expectedTarget = `${target.hosts}/${target.database ?? 'test'}`;
  if (options.apply) {
    if (!target.database) {
      throw new Error(
        'Apply requires MONGO_URI to include an explicit database name.',
      );
    }
    if (options.confirmTarget !== expectedTarget) {
      throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
    }
  }
  console.log(
    `${TAG} mode=${options.apply ? 'APPLY (writes receipts)' : 'DRY RUN (writes nothing)'} target=${expectedTarget}`,
  );

  const client = new MongoClient(uri, {
    appName: 'gogocash-script-backfill-hold-release-receipts',
  });
  await client.connect();
  try {
    const db = client.db();
    if (options.apply && db.databaseName !== target.database) {
      throw new Error(
        'Connected database does not match the explicit MONGO_URI database.',
      );
    }
    const report = await runHoldReleaseBackfill(
      mongoHoldReleaseBackfillStore(db),
      options,
    );
    console.log(JSON.stringify({ target: expectedTarget, ...report }, null, 2));
    if (!options.apply) {
      console.log(
        `${TAG} dry run: nothing was written. The apply needs the founder's go, then: --apply --confirm-target=${expectedTarget}`,
      );
    }
    if (
      (report.writes !== null && report.writes.failed > 0) ||
      report.open_holds_with_backfilled_receipt > 0
    ) {
      process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${TAG} ${redactMongoUri(message, process.env.MONGO_URI)}`);
    process.exitCode = 1;
  });
}
