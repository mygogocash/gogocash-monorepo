/**
 * Monthly partner re-read archive dry-run (#3110 / #3127 C2).
 *
 * Exports a redacted month snapshot of conversions, tracking taps, and
 * missing-order claims — **member id only** (no names, emails, phones).
 *
 * Default is dry-run: prints counts and writes a local NDJSON preview under
 * `tmp/partner-reread-archive/` (gitignored). Does **not** upload to R2 and
 * does **not** touch production unless a founder later runs `--apply`
 * (still local file only in this slice) or the future R2 upload path.
 *
 * Usage:
 *   npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06
 *   npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06 --dry-run
 *
 * Founder-only later (still no prod R2 in this PR):
 *   MONGO_URI='…' npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06 --apply --confirm
 */

import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mongoose from 'mongoose';
import {
  involveCohortRange,
  isInvolveCohort,
} from '../src/withdraw/cronjob/involve-reconciliation-cohorts';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function parseArgs(): {
  month: string;
  isApply: boolean;
  isConfirmed: boolean;
  asJson: boolean;
} {
  const args = process.argv.slice(2);
  let month = '';
  for (const arg of args) {
    if (arg.startsWith('--month=')) {
      month = arg.slice('--month='.length).trim();
    }
  }
  return {
    month,
    isApply: args.includes('--apply'),
    isConfirmed: args.includes('--confirm'),
    asJson: args.includes('--json'),
  };
}

type RedactedRow = {
  kind: 'conversion' | 'tracking_tap' | 'claim';
  member_id: string | null;
  month: string;
  /** Internal ids / statuses only — never PII. */
  record_id: string;
  status?: string;
  partner?: string;
  occurred_at?: string;
};

function memberId(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'toString' in value) {
    return String(value);
  }
  return null;
}

async function main(): Promise<void> {
  const { month, isApply, isConfirmed, asJson } = parseArgs();
  if (!isInvolveCohort(month)) {
    console.error('Usage: --month=YYYY-MM (required)');
    process.exit(2);
  }
  if (isApply && !isConfirmed) {
    console.error('--apply requires --confirm (founder-authorized only)');
    process.exit(2);
  }

  const mongoUri = process.env.MONGO_URI?.trim();
  if (!mongoUri) {
    console.error('MONGO_URI is required (dry-run still needs a read URI)');
    process.exit(2);
  }

  const { start_date, end_date } = involveCohortRange(month);
  const start = new Date(`${start_date}T00:00:00.000Z`);
  // Calendar month number 1–12 as Date.UTC monthIndex yields the 1st of next month.
  const endExclusive = new Date(
    Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1),
  );

  await mongoose.connect(mongoUri, scriptMongoAppNameOption('archive-partner-reread-month'));
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('Mongo connection has no db');

    const conversions = await db
      .collection('conversions')
      .find(
        {
          datetime_conversion: { $gte: start, $lt: endExclusive },
        },
        {
          projection: {
            _id: 1,
            user_id: 1,
            conversion_status: 1,
            source: 1,
            datetime_conversion: 1,
          },
        },
      )
      .limit(50_000)
      .toArray();

    const taps = await db
      .collection('tracking_taps')
      .find(
        {
          occurred_at: { $gte: start, $lt: endExclusive },
        },
        {
          projection: {
            _id: 1,
            user_id: 1,
            partner: 1,
            result: 1,
            occurred_at: 1,
          },
        },
      )
      .limit(50_000)
      .toArray();

    const claims = await db
      .collection('missionorders')
      .find(
        {
          $or: [
            { purchase_date: { $gte: start, $lt: endExclusive } },
            {
              purchaseDate: {
                $gte: start_date,
                $lte: end_date,
              },
            },
          ],
        },
        {
          projection: {
            _id: 1,
            user_id: 1,
            status: 1,
            purchase_date: 1,
            purchaseDate: 1,
          },
        },
      )
      .limit(50_000)
      .toArray();

    const rows: RedactedRow[] = [
      ...conversions.map((doc) => ({
        kind: 'conversion' as const,
        member_id: memberId(doc.user_id),
        month,
        record_id: String(doc._id),
        status: String(doc.conversion_status ?? ''),
        partner: String(doc.source ?? 'involve'),
        occurred_at:
          doc.datetime_conversion instanceof Date
            ? doc.datetime_conversion.toISOString()
            : undefined,
      })),
      ...taps.map((doc) => ({
        kind: 'tracking_tap' as const,
        member_id: memberId(doc.user_id),
        month,
        record_id: String(doc._id),
        status: String(doc.result ?? ''),
        partner: String(doc.partner ?? ''),
        occurred_at:
          doc.occurred_at instanceof Date
            ? doc.occurred_at.toISOString()
            : undefined,
      })),
      ...claims.map((doc) => ({
        kind: 'claim' as const,
        member_id: memberId(doc.user_id),
        month,
        record_id: String(doc._id),
        status: String(doc.status ?? ''),
      })),
    ];

    const summary = {
      month,
      range: { start_date, end_date },
      dry_run: !isApply,
      counts: {
        conversions: conversions.length,
        tracking_taps: taps.length,
        claims: claims.length,
        total: rows.length,
      },
      retention_years: 2,
      pii: 'member_id only',
      r2_upload: false,
    };

    if (asJson) {
      console.log(JSON.stringify({ summary, sample: rows.slice(0, 5) }, null, 2));
    } else {
      console.log(`Partner re-read archive ${isApply ? 'APPLY' : 'DRY-RUN'} month=${month}`);
      console.log(
        `  conversions=${summary.counts.conversions} taps=${summary.counts.tracking_taps} claims=${summary.counts.claims}`,
      );
      console.log('  PII: member_id only; R2 upload: not in this slice (see runbook)');
    }

    if (isApply) {
      const outDir = join(process.cwd(), 'tmp', 'partner-reread-archive');
      mkdirSync(outDir, { recursive: true });
      const outPath = join(outDir, `${month}.ndjson`);
      writeFileSync(
        outPath,
        rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''),
        'utf8',
      );
      console.log(`  wrote local archive ${outPath} (founder: upload to R2 per runbook; keep 2 years)`);
    } else {
      console.log('  dry-run: no file written. Pass --apply --confirm to write local NDJSON.');
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
