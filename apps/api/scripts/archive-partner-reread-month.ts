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
import type { Pool } from 'pg';
import { isInvolveCohort } from '../src/withdraw/cronjob/involve-reconciliation-cohorts';
import {
  archiveMonthBounds,
  PARTNER_REREAD_ARCHIVE_ROW_LIMIT,
  readPartnerRereadArchiveMonth,
  serializeArchiveRows,
  verifyArchiveText,
  type ArchiveReadDb,
} from '../src/withdraw/cronjob/partner-reread-archive';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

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

export function createPartnerRereadArchivePostgresDb(
  pool: Pool,
  month: string,
  schema?: string,
): ArchiveReadDb {
  const conversionsTable = pgScriptTable('conversions', schema);
  const tapsTable = pgScriptTable('tracking_taps', schema);
  const claimsTable = pgScriptTable('mission_orders', schema);
  const { start, endExclusive, startDate } = archiveMonthBounds(month);
  const nextMonthDate = endExclusive.toISOString().slice(0, 10);

  return {
    collection(name: string) {
      return {
        find() {
          return {
            sort() {
              return {
                limit(count: number) {
                  return {
                    async toArray() {
                      if (name === 'conversions') {
                        const { rows } = await pool.query<
                          Record<string, unknown>
                        >(
                          `SELECT id, user_id, conversion_id, offer_id, conversion_status,
                                  source, datetime_conversion, currency, sale_amount, payout
                           FROM ${conversionsTable}
                           WHERE datetime_conversion >= $1 AND datetime_conversion < $2
                           ORDER BY id ASC
                           LIMIT $3`,
                          [start, endExclusive, count],
                        );
                        return rows.map((row) => ({
                          _id: row.id,
                          user_id: row.user_id,
                          conversion_id: pgAsNumber(row.conversion_id),
                          offer_id: pgAsNumber(row.offer_id),
                          conversion_status: row.conversion_status,
                          source: row.source,
                          datetime_conversion: pgAsDate(
                            row.datetime_conversion,
                          ),
                          currency: row.currency,
                          sale_amount: pgAsNumber(row.sale_amount),
                          payout: pgAsNumber(row.payout),
                        }));
                      }
                      if (name === 'tracking_taps') {
                        const { rows } = await pool.query<
                          Record<string, unknown>
                        >(
                          `SELECT id, user_id, partner, result, occurred_at
                           FROM ${tapsTable}
                           WHERE occurred_at >= $1 AND occurred_at < $2
                           ORDER BY id ASC
                           LIMIT $3`,
                          [start, endExclusive, count],
                        );
                        return rows.map((row) => ({
                          _id: row.id,
                          user_id: row.user_id,
                          partner: row.partner,
                          result: row.result,
                          occurred_at: pgAsDate(row.occurred_at),
                        }));
                      }
                      if (name === 'missionorders') {
                        const { rows } = await pool.query<
                          Record<string, unknown>
                        >(
                          `SELECT id, user_id, status, purchase_date, purchase_date_legacy, purchase_date_raw
                           FROM ${claimsTable}
                           WHERE (purchase_date >= $1 AND purchase_date < $2)
                              OR (
                                purchase_date IS NULL
                                AND COALESCE(
                                  purchase_date_legacy,
                                  CASE WHEN jsonb_typeof(purchase_date_raw) = 'string'
                                    THEN purchase_date_raw #>> '{}'
                                    ELSE NULL
                                  END
                                ) >= $3
                                AND COALESCE(
                                  purchase_date_legacy,
                                  CASE WHEN jsonb_typeof(purchase_date_raw) = 'string'
                                    THEN purchase_date_raw #>> '{}'
                                    ELSE NULL
                                  END
                                ) < $4
                              )
                           ORDER BY id ASC
                           LIMIT $5`,
                          [
                            start,
                            endExclusive,
                            startDate,
                            nextMonthDate,
                            count,
                          ],
                        );
                        return rows.map((row) => ({
                          _id: row.id,
                          user_id: row.user_id,
                          status: row.status,
                          purchase_date: pgAsDate(row.purchase_date),
                          purchaseDate:
                            row.purchase_date_legacy ??
                            (typeof row.purchase_date_raw === 'string'
                              ? row.purchase_date_raw
                              : null),
                        }));
                      }
                      throw new Error(
                        `Unsupported Postgres archive collection: "${name}"`,
                      );
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

export async function readPartnerRereadArchiveMonthPostgres(
  pool: Pool,
  month: string,
  schema?: string,
) {
  return readPartnerRereadArchiveMonth(
    createPartnerRereadArchivePostgresDb(pool, month, schema),
    month,
  );
}

async function runExport(month: string, apply: boolean): Promise<void> {
  const limit = PARTNER_REREAD_ARCHIVE_ROW_LIMIT;

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    try {
      const read = await readPartnerRereadArchiveMonthPostgres(
        opened.pool,
        month,
      );
      console.log(
        `${TAG} ${apply ? 'APPLY' : 'DRY-RUN'} month=${month} target=${opened.target.label} conversions=${read.found.conversions} taps=${read.found.taps} claims=${read.found.claims}`,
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
      writeFileSync(outPath, serializeArchiveRows(read.rows), {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
      console.log(`${TAG} wrote ${read.rows.length} rows to ${outPath}`);
      runVerify(month, outPath);
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const mongoUri = process.env.MONGO_URI?.trim();
  if (!mongoUri) fail('MONGO_URI is required (the dry run reads too).');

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

if (require.main === module) {
  main().catch((err) => {
    console.error(
      `${TAG} FATAL: ${redactPostgresSecrets(
        err instanceof Error ? err.message : String(err),
        process.env.POSTGRES_URL,
      )}`,
    );
    process.exit(1);
  });
}
