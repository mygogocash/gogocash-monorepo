/**
 * READ-ONLY audit for #2837 slice 1: offers whose Max cap or upsize Max cap is
 * below 0, and a count of purchases stamped with a Max cap below 0.
 *
 * WHY: a negative Max cap is a debit. The wallet pays min(after-fee amount, cap)
 * (`cappedConversionNet`), so a cap of -5 pays the member -5 on every purchase
 * after the 26 Jul cutoff. Since #3803 the cap in force is stamped on the
 * purchase at first ingest (`terms_max_cap`) and the stamp is never replaced, so
 * a purchase ingested while its offer held a negative cap stays negative after
 * the offer is fixed. A negative upsize Max cap is ignored when paying (only a
 * positive one counts), but it is listed too, so that someone can clear it.
 *
 * Saves refuse a negative cap from #2837 slice 1 on. Stored values that are
 * already negative are not changed by this script or by the PR: a person
 * re-enters each listed cap in admin, and what happens to a stamped purchase is
 * a founder decision.
 *
 * PDPA: the output carries counts and offer ids only (`source:offer_id` and the
 * Mongo `_id`). It never prints a name, a cap value, or a member or purchase id.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:negative-max-cap
 *   npm run audit:negative-max-cap -- --json
 */

import 'dotenv/config';

import {
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type NegativeMaxCapRow = { id: string; offer: string };

export type NegativeMaxCapSummary = {
  negative_max_cap: NegativeMaxCapRow[];
  negative_upsize_max_cap: NegativeMaxCapRow[];
  stamped_negative_purchases: number;
};

const OFFER_FILTER = {
  $or: [
    { max_cap: { $type: 'number', $lt: 0 } },
    { upsize_max_cap: { $type: 'number', $lt: 0 } },
  ],
};

const OFFER_PROJECTION: Record<string, 1 | 0> = {
  _id: 1,
  source: 1,
  offer_id: 1,
  max_cap: 1,
  upsize_max_cap: 1,
};

const STAMPED_FILTER = { terms_max_cap: { $type: 'number', $lt: 0 } };

function byOffer(a: NegativeMaxCapRow, b: NegativeMaxCapRow): number {
  return a.offer.localeCompare(b.offer, 'en', { numeric: true });
}

export async function runNegativeMaxCapAudit(
  db: ReadOnlyAuditDb,
): Promise<NegativeMaxCapSummary> {
  const rows = (await db
    .collection('offers')
    .find(OFFER_FILTER, OFFER_PROJECTION)
    .toArray()) as Record<string, unknown>[];

  const negativeMaxCap: NegativeMaxCapRow[] = [];
  const negativeUpsizeMaxCap: NegativeMaxCapRow[] = [];
  for (const row of rows) {
    // Legacy rows without `source` are Involve, as in the back-pay audit.
    const offer = `${String(row.source ?? 'involve')}:${String(row.offer_id ?? '')}`;
    const id = String(row._id);
    if (typeof row.max_cap === 'number' && row.max_cap < 0) {
      negativeMaxCap.push({ id, offer });
    }
    if (typeof row.upsize_max_cap === 'number' && row.upsize_max_cap < 0) {
      negativeUpsizeMaxCap.push({ id, offer });
    }
  }

  const stamped = await db
    .collection('conversions')
    .countDocuments(STAMPED_FILTER);

  return {
    negative_max_cap: negativeMaxCap.sort(byOffer),
    negative_upsize_max_cap: negativeUpsizeMaxCap.sort(byOffer),
    stamped_negative_purchases: stamped,
  };
}

function listLines(rows: NegativeMaxCapRow[]): string[] {
  return rows.map((row) => `    ${row.offer} (${row.id})`);
}

export function formatNegativeMaxCapReport(
  summary: NegativeMaxCapSummary,
): string {
  return [
    'Offers with a Max cap below 0 (#2837) - read-only',
    `  max_cap below 0: ${summary.negative_max_cap.length}`,
    ...listLines(summary.negative_max_cap),
    `  upsize_max_cap below 0: ${summary.negative_upsize_max_cap.length}`,
    ...listLines(summary.negative_upsize_max_cap),
    `  purchases stamped with a Max cap below 0 (terms_max_cap): ${summary.stamped_negative_purchases}`,
    '',
    '  Saves refuse a negative cap from #2837 slice 1 on. A person re-enters each listed cap in admin.',
    '  Stamped purchases keep their stamp; what happens to them is a founder decision.',
    '  This script is read-only and wrote nothing.',
  ].join('\n');
}

const USAGE = `Usage: npm run audit:negative-max-cap -- [--json]

Read-only audit for #2837. Lists offers whose Max cap or upsize Max cap is below
0 (counts and offer ids only) and counts purchases stamped with a Max cap below
0. Never writes.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-negative-max-cap',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const summary = await runNegativeMaxCapAudit(db);
      return parsed.json
        ? JSON.stringify(
            { audit: 'negative-max-cap', issue: 2837, ...summary },
            null,
            2,
          )
        : formatNegativeMaxCapReport(summary);
    },
  });
}
