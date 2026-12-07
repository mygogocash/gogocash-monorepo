/**
 * Apply an operator's adjudication of the legacy MyCashback companion rows (#810).
 *
 * Input is the sheet `npm run audit:mycashback-companions -- --csv` produced,
 * with the `DECISION_void_or_keep` column filled in per row (`void` or `keep`,
 * case-insensitive; blank rows are skipped and reported). Reads
 * `withdraw_id_tail`, so the sheet can be edited in a spreadsheet and handed
 * back otherwise unchanged.
 *
 * Voiding sets `mycashback_voided_at` (and an optional reason). It deliberately
 * does NOT clear `mycashback_id`:
 *   - `checkWithdraw` selects GOGOCASH withdrawals with `mycashback_id: []`, so
 *     emptying it would reclassify the companion and debit the customer's
 *     GoGoCash balance instead of neutralising anything.
 *   - `{mycashback_id: []}` matches only a literal empty array, never a missing
 *     field, so the two states are not interchangeable.
 *   - Keeping the ids preserves the audit trail, and a void is undone by
 *     unsetting one field (`--unvoid`).
 *
 * Nothing about a customer's MyCashback balance changes either way: the
 * deduction is computed at read time from these rows and was never written to
 * the account.
 *
 * Run:
 *   npm run reconcile:mycashback-companions -- --file decisions.csv            # dry run
 *   npm run reconcile:mycashback-companions -- --file decisions.csv --apply
 *   npm run reconcile:mycashback-companions -- --file decisions.csv --apply --unvoid
 *   npm run reconcile:mycashback-companions -- --file d.csv --apply --reason "ticket 123"
 * Reads MONGO_URI from the environment. Dry run is the default; `--apply` is the
 * only thing that writes.
 */

import 'dotenv/config';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import type { Pool } from 'pg';
import { parseDecisionSheet } from '../src/withdraw/legacy-mycashback-companion-decisions';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

export type ReconcileCompanionOptions = {
  sheetText: string;
  apply: boolean;
  unvoid: boolean;
  reason?: string;
  now?: Date;
  log?: (line: string) => void;
  errorLog?: (line: string) => void;
};

type CompanionDecisionEnv = {
  loadCompanions(): Promise<
    Array<{ id: unknown; amountNet: number; voided: boolean }>
  >;
  updateCompanion(
    id: unknown,
    patch: { voidedAt: Date | null; voidReason: string | null },
  ): Promise<number>;
  countStillSettling(): Promise<number>;
  emptyWarning: string;
};

async function runCompanionReconciliation(
  options: ReconcileCompanionOptions,
  env: CompanionDecisionEnv,
): Promise<{
  exitCode: number;
  companionsCount: number;
  changed: number;
  stillSettling: number | null;
}> {
  const log = options.log ?? ((line: string) => console.log(line));
  const errorLog = options.errorLog ?? ((line: string) => console.error(line));
  const parsed = parseDecisionSheet(options.sheetText);
  if (parsed.invalid.length > 0) {
    errorLog(
      `Refusing to run: ${parsed.invalid.length} row(s) have a decision that is neither "void" nor "keep":`,
    );
    for (const row of parsed.invalid) {
      errorLog(`  ${row.idTail}: "${row.value}"`);
    }
    return {
      exitCode: 1,
      companionsCount: 0,
      changed: 0,
      stillSettling: null,
    };
  }

  const companions = await env.loadCompanions();
  log(
    `[reconcile-legacy-mycashback-companions] ${companions.length} companion row(s) in the database; ` +
      `${parsed.decisions.length} decision(s) in the sheet` +
      (parsed.skipped.length > 0
        ? `; ${parsed.skipped.length} row(s) left blank`
        : ''),
  );
  if (companions.length === 0) {
    log(env.emptyWarning);
    return {
      exitCode: 0,
      companionsCount: 0,
      changed: 0,
      stillSettling: null,
    };
  }

  const byTail = new Map<
    string,
    { id: unknown; amount: number; voided: boolean }[]
  >();
  for (const row of companions) {
    const tail = String(row.id).slice(-8);
    const bucket = byTail.get(tail) ?? [];
    bucket.push({ id: row.id, amount: row.amountNet, voided: row.voided });
    byTail.set(tail, bucket);
  }

  const targets: {
    id: unknown;
    tail: string;
    amount: number;
    note: string;
    voided: boolean;
  }[] = [];
  const unmatched: string[] = [];
  const ambiguous: string[] = [];

  for (const decision of parsed.decisions) {
    if (decision.decision === 'keep') continue;
    const matches = byTail.get(decision.idTail);
    if (!matches || matches.length === 0) {
      unmatched.push(decision.idTail);
      continue;
    }
    if (matches.length > 1) {
      ambiguous.push(decision.idTail);
      continue;
    }
    targets.push({
      id: matches[0].id,
      tail: decision.idTail,
      amount: matches[0].amount,
      note: decision.note,
      voided: matches[0].voided,
    });
  }

  if (unmatched.length > 0) {
    errorLog(
      `  ${unmatched.length} sheet row(s) match no companion: ${unmatched.join(', ')}`,
    );
  }
  if (ambiguous.length > 0) {
    errorLog(
      `  Refusing to run: ${ambiguous.length} id fragment(s) match more than one withdraw: ${ambiguous.join(', ')}`,
    );
    return {
      exitCode: 1,
      companionsCount: companions.length,
      changed: 0,
      stillSettling: null,
    };
  }

  const actionable = targets.filter((target) =>
    options.unvoid ? target.voided : !target.voided,
  );
  const noop = targets.length - actionable.length;
  const verb = options.unvoid ? 'un-void' : 'void';
  const total = actionable.reduce((sum, target) => sum + target.amount, 0);
  log(
    `  ${verb}: ${actionable.length} row(s), ${Math.round(total * 100) / 100} THB of scheduled debit` +
      (noop > 0 ? `; ${noop} row(s) already in that state` : ''),
  );

  if (!options.apply) {
    for (const target of actionable) {
      log(
        `    would ${verb} w/${target.tail}  ${target.amount.toFixed(2)} THB`,
      );
    }
    log('  DRY RUN — nothing written. Re-run with --apply.');
    return {
      exitCode: 0,
      companionsCount: companions.length,
      changed: 0,
      stillSettling: null,
    };
  }

  let changed = 0;
  for (const target of actionable) {
    const count = await env.updateCompanion(target.id, {
      voidedAt: options.unvoid ? null : (options.now ?? new Date()),
      voidReason: options.unvoid ? null : target.note || options.reason || null,
    });
    changed += count;
  }
  log(`  APPLIED — ${changed} row(s) updated.`);

  const stillSettling = await env.countStillSettling();
  log(`  companions that still settle: ${stillSettling}`);
  return {
    exitCode: 0,
    companionsCount: companions.length,
    changed,
    stillSettling,
  };
}

export async function runReconcileLegacyMyCashbackCompanionsPostgres(
  pool: Pool,
  options: ReconcileCompanionOptions,
  schema?: string,
) {
  const withdrawsTable = pgScriptTable('withdraws', schema);
  return runCompanionReconciliation(options, {
    emptyWarning:
      '  Nothing to reconcile. If that is unexpected, check POSTGRES_URL points at the right database.',
    async loadCompanions() {
      const { rows } = await pool.query<{
        id: string;
        amount_net: unknown;
        mycashback_voided_at: unknown;
      }>(
        `SELECT id, amount_net, mycashback_voided_at
         FROM ${withdrawsTable}
         WHERE mycashback_id IS NOT NULL
           AND array_length(mycashback_id, 1) > 0
         ORDER BY id ASC`,
      );
      return rows.map((row) => ({
        id: row.id,
        amountNet: pgAsNumber(row.amount_net) ?? 0,
        voided: Boolean(row.mycashback_voided_at),
      }));
    },
    async updateCompanion(id, patch) {
      const result = await pool.query(
        `UPDATE ${withdrawsTable}
         SET mycashback_voided_at = $2,
             mycashback_void_reason = $3,
             updated_at = NOW(),
             updated_at_kind = NULL,
             updated_at_raw = NULL,
             stored_absent_keys = NULLIF(
               ARRAY(
                 SELECT k
                 FROM unnest(COALESCE(stored_absent_keys, '{}'::text[])) AS k
                 WHERE k NOT IN (
                   'updatedAt',
                   'updated_at',
                   'mycashback_voided_at',
                   'mycashback_void_reason'
                 )
               ),
               '{}'::text[]
             ),
             stored_null_keys = NULLIF(
               ARRAY(
                 SELECT DISTINCT k
                 FROM unnest(
                   ARRAY(
                     SELECT k
                     FROM unnest(COALESCE(stored_null_keys, '{}'::text[])) AS k
                     WHERE k NOT IN (
                       'updatedAt',
                       'updated_at',
                       'mycashback_voided_at',
                       'mycashback_void_reason'
                     )
                   )
                   || CASE
                        WHEN $2::timestamptz IS NULL
                        THEN ARRAY['mycashback_voided_at']
                        ELSE '{}'::text[]
                      END
                   || CASE
                        WHEN $3::text IS NULL
                        THEN ARRAY['mycashback_void_reason']
                        ELSE '{}'::text[]
                      END
                 ) AS k
               ),
               '{}'::text[]
             )
         WHERE id = $1`,
        [String(id), patch.voidedAt, patch.voidReason],
      );
      return result.rowCount ?? 0;
    },
    async countStillSettling() {
      const { rows } = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM ${withdrawsTable}
         WHERE mycashback_id IS NOT NULL
           AND array_length(mycashback_id, 1) > 0
           AND status = ANY($1::text[])
           AND mycashback_voided_at IS NULL`,
        [['approved', 'pending', 'paid']],
      );
      return rows[0]?.cnt ?? 0;
    },
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const unvoid = argv.includes('--unvoid');
  const fileIndex = argv.indexOf('--file');
  const reasonIndex = argv.indexOf('--reason');
  const reason = reasonIndex >= 0 ? (argv[reasonIndex + 1] ?? '') : '';

  if (fileIndex < 0 || !argv[fileIndex + 1]) {
    console.error(
      'Pass --file <decisions.csv> (the audit sheet with decisions filled in).',
    );
    process.exit(1);
  }
  const sheetText = readFileSync(argv[fileIndex + 1], 'utf8');

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    try {
      const result = await runReconcileLegacyMyCashbackCompanionsPostgres(
        opened.pool,
        { sheetText, apply, unvoid, reason },
      );
      if (result.exitCode !== 0) process.exit(result.exitCode);
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  try {
    const db = mongoose.connection.db;
    if (!db) {
      console.error('No database handle after connect. Aborting.');
      process.exit(1);
    }
    const withdraws = db.collection('withdraws');
    const result = await runCompanionReconciliation(
      { sheetText, apply, unvoid, reason },
      {
        emptyWarning:
          '  Nothing to reconcile. If that is unexpected, check MONGO_URI points at the right database.',
        async loadCompanions() {
          const rows = await withdraws
            .find({ mycashback_id: { $exists: true, $ne: [] } })
            .project({
              _id: 1,
              amount_net: 1,
              status: 1,
              mycashback_voided_at: 1,
            })
            .toArray();
          return rows.map((row) => ({
            id: row._id,
            amountNet: Number(row.amount_net) || 0,
            voided: Boolean(row.mycashback_voided_at),
          }));
        },
        async updateCompanion(id, patch) {
          const update = {
            $set: {
              mycashback_voided_at: patch.voidedAt,
              mycashback_void_reason: patch.voidReason,
            },
          };
          const res = await withdraws.updateOne({ _id: id }, update);
          return res.modifiedCount;
        },
        async countStillSettling() {
          return withdraws.countDocuments({
            mycashback_id: { $exists: true, $ne: [] },
            status: { $in: ['approved', 'pending', 'paid'] },
            mycashback_voided_at: null,
          });
        },
      },
    );
    if (result.exitCode !== 0) process.exit(result.exitCode);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      '[reconcile-legacy-mycashback-companions] failed:',
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exit(1);
  });
}
