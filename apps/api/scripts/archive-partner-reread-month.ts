/**
 * Monthly archive of orders, taps and missing-order claims (#3110).
 *
 * Reads one calendar month (UTC) of `conversions`, `tracking_taps` and
 * `missionorders` and builds redacted rows: the member id and order facts
 * only, never a name, email, phone, address or raw partner payload (see
 * `src/withdraw/cronjob/partner-reread-archive.ts` for the allowlist).
 *
 * DRY-RUN BY DEFAULT: prints counts and writes nothing. It never uploads
 * anywhere. The worker can now store the file itself (PARTNER_ARCHIVE_UPLOAD_ENABLED,
 * docs/partner-reread-archive-runbook.md section 4); this script still does not.
 *
 * Usage:
 *   # Counts only (needs a read-only MONGO_URI):
 *   MONGO_URI='<uri>' npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06
 *
 *   # Write the file (founder-authorized only). It goes to --out=<dir>, or a
 *   # private folder under the system temp directory, never into the repo,
 *   # with owner-only permissions; an existing file is never overwritten:
 *   MONGO_URI='<uri>' npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06 --apply --confirm
 *
 *   # Restore check of a written file (no database needed):
 *   npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06 --verify=<file>
 */

import 'dotenv/config';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import mongoose from 'mongoose';
import { isInvolveCohort } from '../src/withdraw/cronjob/involve-reconciliation-cohorts';
import {
  PARTNER_REREAD_ARCHIVE_ROW_LIMIT,
  readPartnerRereadArchiveMonth,
  serializeArchiveRows,
  verifyArchiveText,
  type ArchiveReadDb,
} from '../src/withdraw/cronjob/partner-reread-archive';

const TAG = '[archive-partner-reread-month]';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length)
    .trim();
}

function fail(message: string, code = 2): never {
  console.error(`${TAG} ${message}`);
  process.exit(code);
}

function runVerify(month: string, file: string): void {
  const result = verifyArchiveText(readFileSync(resolve(file), 'utf8'), month);
  console.log(
    `${TAG} VERIFY month=${month} conversions=${result.counts.conversion} taps=${result.counts.tracking_tap} claims=${result.counts.claim}`,
  );
  for (const problem of result.problems.slice(0, 50)) {
    console.log(`  ${problem}`);
  }
  if (!result.ok) {
    fail(`restore check FAILED with ${result.problems.length} problem(s)`, 1);
  }
  console.log(`${TAG} restore check passed`);
}

async function runExport(month: string, apply: boolean): Promise<void> {
  const mongoUri = process.env.MONGO_URI?.trim();
  if (!mongoUri) fail('MONGO_URI is required (the dry run reads too).');

  const limit = PARTNER_REREAD_ARCHIVE_ROW_LIMIT;

  await mongoose.connect(mongoUri);
  try {
    const db = mongoose.connection.db;
    if (!db) fail('Mongo connection has no database handle.', 1);

    const read = await readPartnerRereadArchiveMonth(
      db as unknown as ArchiveReadDb,
      month,
    );

    console.log(
      `${TAG} ${apply ? 'APPLY' : 'DRY-RUN'} month=${month} conversions=${read.found.conversions} taps=${read.found.taps} claims=${read.found.claims}`,
    );
    console.log(
      `${TAG} fields: member id and order facts only; nothing is uploaded`,
    );
    if (read.tooMany.length > 0) {
      fail(
        `more than ${limit} rows in ${read.tooMany.join(', ')}; refusing a partial archive`,
        3,
      );
    }

    if (!apply) {
      console.log(
        `${TAG} dry run: no file written. Add --apply --confirm to write it.`,
      );
      return;
    }

    const outDir = resolve(
      argument('out') || join(tmpdir(), 'gogocash-partner-reread-archive'),
    );
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const outPath = join(outDir, `${month}.ndjson`);
    // `wx`: never overwrite an earlier archive of the same month.
    writeFileSync(outPath, serializeArchiveRows(read.rows), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    console.log(`${TAG} wrote ${read.rows.length} rows to ${outPath}`);
    runVerify(month, outPath);
  } finally {
    await mongoose.disconnect();
  }
}

async function main(): Promise<void> {
  const month = argument('month') ?? '';
  if (!isInvolveCohort(month)) fail('--month=YYYY-MM is required.');

  const verify = argument('verify');
  if (verify) {
    runVerify(month, verify);
    return;
  }

  const apply = process.argv.includes('--apply');
  if (apply && !process.argv.includes('--confirm')) {
    fail('--apply requires --confirm (founder-authorized only).');
  }
  await runExport(month, apply);
}

main().catch((err) => {
  console.error(
    `${TAG} FATAL: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
