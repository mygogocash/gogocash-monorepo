/**
 * #1939 population A: normalize separator-formatted payout account numbers.
 *
 * 25 of 353 stored `withdrawmethods` rows carry an `account_no` written with
 * human separators (hyphens/spaces). The shared payout rule normalizes before
 * checking, so these rows PASS withdrawal submission — but the save path's raw
 * `@Matches(/^[0-9]+$/)` on `CreateWithdrawMethod.account_no` now runs after
 * `normalizePayoutDigits`, so a live save accepts the stored form. This
 * migration still rewrites stored values so reads, unique-index identity, and
 * admin views match the digits the payout rule already uses.
 *
 * ## What it deliberately does NOT touch
 *
 * Population B — rows whose value still fails the shared rule after
 * normalization (letters, Thai script, no digits). There is no safe automated
 * repair for those; guessing a bank account number is not an option on a money
 * path. They are counted and masked in the report for the support workflow.
 *
 * ## The collision guard, which is the dangerous part
 *
 * `uniq_withdraw_method_user_account_no` is a UNIQUE index on
 * `{user_id, account_no}`. A member who saved both "123-456-7890" and
 * "1234567890" has two rows that normalize to the same identity — rewriting
 * one would throw E11000 mid-run (or, worse, tempt a merge). Candidates whose
 * normalized value already exists for the same user are SKIPPED and reported;
 * deduplicating a member's payout methods is a human decision, not a data
 * migration's.
 *
 * ## Reversibility
 *
 * Money-path mutations must be reversible. Each rewritten row keeps its
 * original value in `account_no_premigration` with a timestamp in
 * `account_no_digits_migrated_at`. The fields are additive; the unique index's
 * partial filter reads only `account_no`, so they cannot collide with it.
 *
 * Idempotent: a second run finds no candidates (values are already digit-only)
 * and rewrites nothing.
 *
 * PDPA: no account number is ever printed. Output is counts plus the same
 * masked last-6-of-_id references the read-only audit uses.
 *
 * Usage:
 *   MONGO_URI='<uri>' node -r ./scripts/register-swc-runtime.cjs \
 *     scripts/migrate-withdraw-method-account-digits.ts            # dry run
 *   ... --apply                                                    # write
 *
 * Verify afterwards with the read-only audit:
 *   npm run audit:payout-identifier-validation
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import { normalizePayoutDigits } from '@gogocash/contracts';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

export type MigrateAccountDigitsOptions = { apply: boolean };

export function parseMigrateAccountDigitsOptions(
  argv: readonly string[],
): MigrateAccountDigitsOptions {
  // `--dry-run` beats `--apply`: an operator passing both is contradicting
  // themselves, and ambiguity must not resolve to the writing reading.
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

/** The subset of a stored row this migration reads. Loose: it comes from Mongo. */
export type StoredWithdrawMethodRow = {
  _id: unknown;
  user_id?: unknown;
  account_no?: unknown;
};

export type AccountDigitsPlanEntry = {
  /** Masked last-6 reference, matching the audit script's idiom. */
  ref: string;
  action: 'rewrite' | 'skip_collision' | 'skip_not_recoverable';
};

export type AccountDigitsPlan = {
  scanned: number;
  /** Rows already digit-only — untouched, uncounted as candidates. */
  alreadyClean: number;
  entries: AccountDigitsPlanEntry[];
};

/** Last 6 of the ObjectId — enough to look up, not enough to identify. */
function maskId(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

const DIGITS_ONLY = /^[0-9]+$/;

/**
 * Matches the save path's post-normalization acceptance: pure digits within
 * the shared 4–20 bound. Deliberately NOT the full shared evaluator — that
 * also enforces PromptPay length shapes, and a stored PromptPay row that
 * normalizes to digits is exactly as saveable after this rewrite as any bank
 * row; shape questions belong to the rule at write time, not to this cleanup.
 */
function isRecoverable(normalized: string): boolean {
  return (
    DIGITS_ONLY.test(normalized) &&
    normalized.length >= 4 &&
    normalized.length <= 20
  );
}

/**
 * Pure planner, so the decision table is unit-testable without Mongo.
 *
 * Collision guard: the set of `${user_id}:${account_no}` identities already
 * stored (all rows, clean ones included) is consulted before any rewrite, and
 * each planned rewrite claims its identity — so two separator variants of the
 * SAME number on the same user cannot both be rewritten into a duplicate pair
 * mid-run.
 */
export function planAccountDigitsMigration(
  rows: readonly StoredWithdrawMethodRow[],
): AccountDigitsPlan {
  const existingIdentities = new Set(
    rows
      .filter((row) => typeof row.account_no === 'string')
      .map((row) => `${String(row.user_id ?? '')}:${String(row.account_no)}`),
  );

  const plan: AccountDigitsPlan = { scanned: 0, alreadyClean: 0, entries: [] };

  for (const row of rows) {
    if (typeof row.account_no !== 'string') continue;
    plan.scanned += 1;

    if (DIGITS_ONLY.test(row.account_no)) {
      plan.alreadyClean += 1;
      continue;
    }

    const normalized = normalizePayoutDigits(row.account_no);
    if (!isRecoverable(normalized)) {
      plan.entries.push({
        ref: maskId(row._id),
        action: 'skip_not_recoverable',
      });
      continue;
    }

    const identity = `${String(row.user_id ?? '')}:${normalized}`;
    if (existingIdentities.has(identity)) {
      plan.entries.push({ ref: maskId(row._id), action: 'skip_collision' });
      continue;
    }

    existingIdentities.add(identity);
    plan.entries.push({ ref: maskId(row._id), action: 'rewrite' });
  }

  return plan;
}

async function main(): Promise<void> {
  const options = parseMigrateAccountDigitsOptions(process.argv.slice(2));

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error('MONGO_URI is required');
  }

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('migrate-withdraw-method-account-digits'),
  );
  const collection = mongoose.connection.db.collection('withdrawmethods');

  try {
    const rows = (await collection
      .find({}, { projection: { user_id: 1, account_no: 1 } })
      .toArray()) as unknown as (StoredWithdrawMethodRow & {
      _id: mongoose.Types.ObjectId;
    })[];

    const plan = planAccountDigitsMigration(rows);
    const counts = {
      rewrite: 0,
      skip_collision: 0,
      skip_not_recoverable: 0,
    };
    for (const entry of plan.entries) counts[entry.action] += 1;

    console.log('[migrate-withdraw-method-account-digits] plan');
    console.log(
      `  mode                   ${options.apply ? 'APPLY' : 'DRY RUN'}`,
    );
    console.log(`  scanned                ${plan.scanned}`);
    console.log(`  already clean          ${plan.alreadyClean}`);
    console.log(`  rewrite                ${counts.rewrite}`);
    console.log(`  skip (collision)       ${counts.skip_collision}`);
    console.log(`  skip (not recoverable) ${counts.skip_not_recoverable}`);
    for (const entry of plan.entries) {
      console.log(`    ${entry.action.padEnd(22)} ${entry.ref}`);
    }

    if (!options.apply) {
      console.log(
        '[migrate-withdraw-method-account-digits] dry run — nothing written',
      );
      return;
    }

    // Re-derive per row at write time and guard the filter on the ORIGINAL
    // value, so a row changed between read and write is left alone rather than
    // overwritten from stale data.
    const rewriteRefs = new Set(
      plan.entries
        .filter((entry) => entry.action === 'rewrite')
        .map((entry) => entry.ref),
    );
    let written = 0;
    const now = new Date();
    for (const row of rows) {
      if (typeof row.account_no !== 'string') continue;
      if (!rewriteRefs.has(maskId(row._id))) continue;
      const normalized = normalizePayoutDigits(row.account_no);
      const result = await collection.updateOne(
        { _id: row._id, account_no: row.account_no },
        {
          $set: {
            account_no: normalized,
            account_no_premigration: row.account_no,
            account_no_digits_migrated_at: now,
          },
        },
      );
      written += result.modifiedCount;
    }

    console.log(
      `[migrate-withdraw-method-account-digits] applied — ${written} of ${counts.rewrite} planned rows rewritten` +
        (written === counts.rewrite
          ? ''
          : ' (the difference changed between read and write; re-run to reassess)'),
    );
    console.log(
      'Verify: npm run audit:payout-identifier-validation — population A should no longer appear.',
    );
  } finally {
    await mongoose.disconnect();
  }
}

// Only run when invoked directly, so the exported planner stays unit-testable.
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('[migrate-withdraw-method-account-digits]', error);
    process.exitCode = 1;
  });
}
