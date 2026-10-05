/**
 * READ-ONLY false-reject audit for payout identifier validation.
 *
 * Answers the one question that gates flipping
 * `WITHDRAW_PAYOUT_VALIDATION=enforce`: how much of the data ALREADY STORED
 * would the new rules reject?
 *
 * The shadow log only reports on live traffic, so it needs organic payout
 * activity to say anything at all — on a quiet day it reports zero rejections
 * out of zero requests, which looks like a clean signal and is not one. This
 * script measures the real false-reject rate immediately, against every stored
 * payout destination.
 *
 * Opens no write path: `find()` + `countDocuments()` only, no --apply.
 *
 * PDPA: NEVER prints a bank account number, PromptPay ID, or owner name.
 * Output is counts grouped by field + reason. Bank account numbers and citizen
 * IDs are exactly the member data the policy covers, and this is the same
 * discipline the runtime shadow logger uses (field + reason, never the value).
 * The only identifying output is a masked record id, so an operator can find a
 * specific row without this script's stdout carrying payout details.
 *
 * Reading the result:
 *   total_rejected: 0        -> enforcing rejects nothing that already exists.
 *   by_reason.promptpay_length -> the rule tightened most (the old client
 *                                 accepted a 25-digit "phone"). Expect the
 *                                 largest share here if anywhere.
 *   by_reason.account_number_length -> the 4-20 digit bound is a judgement
 *                                 call, not derived from this data. A non-zero
 *                                 count here means revisit the bound, not the
 *                                 member.
 *
 * A non-zero total does NOT mean "do not enforce" — it means those rows would
 * fail on their next write, so decide per reason whether to widen the rule or
 * to migrate the data first.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run audit:payout-identifier-validation
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import {
  evaluatePayoutAccountName,
  evaluatePayoutAccountNumber,
  evaluatePayoutBankCode,
  evaluatePayoutBankName,
  type PayoutIdentifierResult,
} from '@gogocash/contracts';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name.ts';

type StoredPayoutMethod = {
  _id: unknown;
  account_no?: unknown;
  account_name?: unknown;
  bank_name?: unknown;
  bank_code?: unknown;
};

type Finding = {
  /** Last 6 characters of the record id — enough to look up, not to identify. */
  ref: string;
  field: string;
  reason: string;
};

/** Last 6 of the ObjectId, matching the masked-reference idiom used elsewhere. */
function maskId(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

function collect(
  results: ReadonlyArray<readonly [string, PayoutIdentifierResult]>,
  id: unknown,
): Finding[] {
  return results.flatMap(([field, result]) =>
    result.ok === true
      ? []
      : [{ ref: maskId(id), field, reason: result.reason }],
  );
}

function tally(findings: readonly Finding[]): Record<string, number> {
  return findings.reduce<Record<string, number>>((acc, finding) => {
    acc[finding.reason] = (acc[finding.reason] ?? 0) + 1;
    return acc;
  }, {});
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('audit-payout-identifier-validation'),
  );
  try {
    const collection = mongoose.connection.db.collection<StoredPayoutMethod>(
      'withdrawmethods',
    );
    const total = await collection.countDocuments();

    // Projection is deliberate: pull only the four validated fields, so no
    // unrelated member data is read into this process at all.
    const rows = await collection
      .find(
        {},
        {
          projection: {
            _id: 1,
            account_no: 1,
            account_name: 1,
            bank_name: 1,
            bank_code: 1,
          },
        },
      )
      .toArray();

    const findings: Finding[] = [];
    let missingFields = 0;

    for (const row of rows) {
      const bankName =
        typeof row.bank_name === 'string' ? row.bank_name : undefined;

      // Absent values are not rejections — both payout DTOs are deliberately
      // partial, and the validators skip undefined. Count them separately so a
      // sparse record is not mistaken for a clean one.
      const checks: Array<readonly [string, PayoutIdentifierResult]> = [];
      if (typeof row.account_name === 'string') {
        checks.push(['account_name', evaluatePayoutAccountName(row.account_name)]);
      } else missingFields += 1;
      if (bankName !== undefined) {
        checks.push(['bank_name', evaluatePayoutBankName(bankName)]);
      } else missingFields += 1;
      if (typeof row.bank_code === 'string') {
        checks.push(['bank_code', evaluatePayoutBankCode(row.bank_code)]);
      } else missingFields += 1;
      if (typeof row.account_no === 'string') {
        checks.push([
          'account_number',
          evaluatePayoutAccountNumber(row.account_no, bankName),
        ]);
      } else missingFields += 1;

      findings.push(...collect(checks, row._id));
    }

    const promptPayRows = rows.filter(
      (row) =>
        typeof row.bank_name === 'string' &&
        row.bank_name.toLowerCase().includes('promptpay'),
    ).length;

    console.log(
      JSON.stringify(
        {
          collection: 'withdrawmethods',
          scanned: total,
          promptpay_rows: promptPayRows,
          bank_rows: total - promptPayRows,
          absent_fields: missingFields,
          total_rejected: findings.length,
          distinct_records_rejected: new Set(findings.map((f) => f.ref)).size,
          by_reason: tally(findings),
          by_field: findings.reduce<Record<string, number>>((acc, f) => {
            acc[f.field] = (acc[f.field] ?? 0) + 1;
            return acc;
          }, {}),
          // Masked refs only — look the row up by id, never from this output.
          sample_refs: [...new Set(findings.map((f) => f.ref))].slice(0, 20),
          verdict:
            findings.length === 0
              ? 'SAFE: enforcing rejects nothing that is already stored.'
              : `REVIEW: ${findings.length} stored value(s) would fail on their next write. Decide per reason: widen the rule, or migrate the data.`,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
