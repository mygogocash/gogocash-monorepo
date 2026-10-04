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
import { parseDecisionSheet } from '../src/withdraw/legacy-mycashback-companion-decisions';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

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
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  const parsed = parseDecisionSheet(readFileSync(argv[fileIndex + 1], 'utf8'));
  if (parsed.invalid.length > 0) {
    console.error(
      `Refusing to run: ${parsed.invalid.length} row(s) have a decision that is neither "void" nor "keep":`,
    );
    for (const row of parsed.invalid) {
      console.error(`  ${row.idTail}: "${row.value}"`);
    }
    process.exit(1);
  }

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('reconcile-legacy-mycashback-companions'),
  );
  const db = mongoose.connection.db;
  if (!db) {
    console.error('No database handle after connect. Aborting.');
    process.exit(1);
  }
  const withdraws = db.collection('withdraws');

  const companions = await withdraws
    .find({ mycashback_id: { $exists: true, $ne: [] } })
    .project({ _id: 1, amount_net: 1, status: 1, mycashback_voided_at: 1 })
    .toArray();

  // #832: an empty scan must never read as success.
  console.log(
    `[reconcile-legacy-mycashback-companions] ${companions.length} companion row(s) in the database; ` +
      `${parsed.decisions.length} decision(s) in the sheet` +
      (parsed.skipped.length > 0
        ? `; ${parsed.skipped.length} row(s) left blank`
        : ''),
  );
  if (companions.length === 0) {
    console.log(
      '  Nothing to reconcile. If that is unexpected, check MONGO_URI points at the right database.',
    );
    await mongoose.disconnect();
    return;
  }

  const byTail = new Map<
    string,
    { id: unknown; amount: number; voided: boolean }[]
  >();
  for (const row of companions) {
    const tail = String(row._id).slice(-8);
    const bucket = byTail.get(tail) ?? [];
    bucket.push({
      id: row._id,
      amount: Number(row.amount_net) || 0,
      voided: Boolean(row.mycashback_voided_at),
    });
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
    // An 8-character suffix is not guaranteed unique. Refuse rather than guess.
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
    console.error(
      `  ${unmatched.length} sheet row(s) match no companion: ${unmatched.join(', ')}`,
    );
  }
  if (ambiguous.length > 0) {
    console.error(
      `  Refusing to run: ${ambiguous.length} id fragment(s) match more than one withdraw: ${ambiguous.join(', ')}`,
    );
    await mongoose.disconnect();
    process.exit(1);
  }

  // Re-running is idempotent, and saying so beats silently reporting 0 changes.
  const actionable = targets.filter((target) =>
    unvoid ? target.voided : !target.voided,
  );
  const noop = targets.length - actionable.length;
  const verb = unvoid ? 'un-void' : 'void';
  const total = actionable.reduce((sum, target) => sum + target.amount, 0);
  console.log(
    `  ${verb}: ${actionable.length} row(s), ${Math.round(total * 100) / 100} THB of scheduled debit` +
      (noop > 0 ? `; ${noop} row(s) already in that state` : ''),
  );

  if (!apply) {
    for (const target of actionable) {
      console.log(
        `    would ${verb} w/${target.tail}  ${target.amount.toFixed(2)} THB`,
      );
    }
    console.log('  DRY RUN — nothing written. Re-run with --apply.');
    await mongoose.disconnect();
    return;
  }

  let changed = 0;
  for (const target of actionable) {
    const update = unvoid
      ? { $set: { mycashback_voided_at: null, mycashback_void_reason: null } }
      : {
          $set: {
            mycashback_voided_at: new Date(),
            mycashback_void_reason: target.note || reason || null,
          },
        };
    const result = await withdraws.updateOne({ _id: target.id }, update);
    changed += result.modifiedCount;
  }
  console.log(`  APPLIED — ${changed} row(s) updated.`);

  const stillSettling = await withdraws.countDocuments({
    mycashback_id: { $exists: true, $ne: [] },
    status: { $in: ['approved', 'pending', 'paid'] },
    mycashback_voided_at: null,
  });
  console.log(`  companions that still settle: ${stillSettling}`);

  await mongoose.disconnect();
}

main().catch((error) => {
  console.error('[reconcile-legacy-mycashback-companions] failed:', error);
  process.exit(1);
});
