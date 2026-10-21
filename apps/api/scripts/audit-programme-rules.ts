/**
 * READ-ONLY dry run for #3130 slice D: the programme-rules state of every
 * partner programme that is live in the app now.
 *
 * WHY THIS EXISTS: going live now needs a promotion-rules record an operator
 * entered (owner decision, 3 Oct 2026), and a programme whose rules prohibit
 * cashback cannot go live. That gate never touches a programme that is
 * already live. This script lists those live programmes instead, so a person
 * can act on them: the ones whose rules or partner terms prohibit cashback
 * first (the five #3118 programmes are the expected hits), then the ones whose
 * partner terms changed since an operator checked them, then the ones with no
 * rules record yet, then the ones due their monthly re-check.
 *
 * It also shows what a terms backfill WOULD write: one baseline
 * `partner_terms` record per live programme that has stored partner text and
 * no record yet. It never writes it: there is no write path, and write flags
 * are refused. The partner sync writes those records itself on its next run.
 *
 * Reads `offers` and `programme_rules` only. Prints catalogue data only
 * (programme ids, names, method keys). No member data.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:programme-rules
 *   npm run audit:programme-rules -- --json
 */

import 'dotenv/config';

import { ACTIVE_OFFER_FILTER } from '../src/offer/active-offer-filter';
import { programmeKeyOf } from '../src/programme-rules/programme-rules.policy';
import {
  latestBySequence,
  programmeIdsBySource,
  programmeRulesReportRow,
  programmeRulesState,
  sortAndCountReportRows,
  type ProgrammeRulesOfferRow,
  type ProgrammeRulesReportCounts,
  type ProgrammeRulesReportRow,
  type ProgrammeRulesRow,
} from '../src/programme-rules/programme-rules.report';
import { PROGRAMME_RULES_COLLECTION } from '../src/programme-rules/schemas/programme-rules-record.schema';
import {
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

const OFFER_PROJECTION = {
  _id: 1,
  source: 1,
  offer_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  partner_display_name: 1,
  partner_description: 1,
  description: 1,
  countries: 1,
  countries_iso: 1,
  cashback_allowed: 1,
} as const;

const RULES_PROJECTION = {
  source: 1,
  programme_id: 1,
  kind: 1,
  sequence: 1,
  cashback: 1,
  allowed_methods: 1,
  prohibited_methods: 1,
  recorded_at: 1,
  checked_on: 1,
  terms_hash: 1,
  parse_status: 1,
  against_terms_hash: 1,
} as const;

const IN_CHUNK = 500;

export type ProgrammeRulesAudit = {
  generated_at: string;
  counts: ProgrammeRulesReportCounts;
  /** Baseline `partner_terms` records a backfill would write. Never written. */
  would_backfill_terms: number;
  rows: ProgrammeRulesReportRow[];
};

async function latestRows(
  db: ReadOnlyAuditDb,
  source: string,
  ids: readonly string[],
  kind: 'operator' | 'partner_terms',
): Promise<Map<string, ProgrammeRulesRow>> {
  const rows: ProgrammeRulesRow[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    rows.push(
      ...(await db
        .collection(PROGRAMME_RULES_COLLECTION)
        .find(
          { source, kind, programme_id: { $in: ids.slice(i, i + IN_CHUNK) } },
          RULES_PROJECTION,
        )
        .toArray()),
    );
  }
  return latestBySequence(rows);
}

export async function runProgrammeRulesAudit(
  db: ReadOnlyAuditDb,
  now: Date = new Date(),
): Promise<ProgrammeRulesAudit> {
  const offers = (await db
    .collection('offers')
    .find({ ...ACTIVE_OFFER_FILTER }, OFFER_PROJECTION, { sort: { _id: 1 } })
    .toArray()) as ProgrammeRulesOfferRow[];

  const operator = new Map<string, ProgrammeRulesRow>();
  const terms = new Map<string, ProgrammeRulesRow>();
  for (const [source, ids] of programmeIdsBySource(offers)) {
    for (const [id, row] of await latestRows(db, source, ids, 'operator')) {
      operator.set(`${source}:${id}`, row);
    }
    for (const [id, row] of await latestRows(
      db,
      source,
      ids,
      'partner_terms',
    )) {
      terms.set(`${source}:${id}`, row);
    }
  }

  let wouldBackfill = 0;
  const rows = offers.map((offer) => {
    const key = programmeKeyOf(offer);
    const id = key ? `${key.source}:${key.programme_id}` : '';
    const state = programmeRulesState(offer, operator.get(id), terms.get(id));
    if (key && !terms.get(id) && state.partnerTerms?.from === 'stored_text') {
      wouldBackfill += 1;
    }
    return programmeRulesReportRow(offer, key, state, now);
  });
  return {
    generated_at: now.toISOString(),
    would_backfill_terms: wouldBackfill,
    ...sortAndCountReportRows(rows),
  };
}

export function formatProgrammeRulesAudit(audit: ProgrammeRulesAudit): string {
  const answer = (value: boolean | null) =>
    value === null ? 'unanswered' : value ? 'yes' : 'no';
  const line = (row: ProgrammeRulesReportRow) =>
    [
      `  ${row.source}:${row.programme_id ?? '-'}`,
      row.name || '(no name)',
      `[${row.countries.join(',')}]`,
      `rules=${row.has_rules ? row.rules_cashback : 'none'}`,
      `terms=${row.partner_terms_cashback ?? 'none'}` +
        (row.partner_terms_from === 'stored_text' ? ' (stored text)' : ''),
      row.prohibited_methods.length
        ? `prohibited=${row.prohibited_methods.join(',')}`
        : '',
      `partner-allows-cashback=${answer(row.cashback_allowed)}`,
    ]
      .filter(Boolean)
      .join('  ');
  const section = (title: string, rows: ProgrammeRulesReportRow[]) =>
    rows.length ? [`${title} (${rows.length}):`, ...rows.map(line), ''] : [];
  const { rows, counts } = audit;
  return [
    `Programme rules, live programmes (read-only, ${audit.generated_at})`,
    `Live: ${counts.live}  prohibit cashback: ${counts.prohibits_cashback}  terms changed: ${counts.terms_changed}  no rules: ${counts.no_rules}  re-check due: ${counts.recheck_due}`,
    '',
    ...section(
      'Rules or partner terms prohibit cashback (stay live; a person decides)',
      rows.filter((row) => row.prohibits_cashback),
    ),
    ...section(
      'Partner terms changed since the last check',
      rows.filter(
        (row) => !row.prohibits_cashback && row.terms_changed_since_check,
      ),
    ),
    ...section(
      'No rules record yet (cannot be put live again until recorded)',
      rows.filter(
        (row) =>
          !row.prohibits_cashback &&
          !row.terms_changed_since_check &&
          !row.has_rules,
      ),
    ),
    ...section(
      'Re-check due (older than 31 days)',
      rows.filter(
        (row) =>
          !row.prohibits_cashback &&
          !row.terms_changed_since_check &&
          row.has_rules &&
          row.recheck_due,
      ),
    ),
    `Dry run: a terms backfill would append ${audit.would_backfill_terms} baseline partner_terms record(s). Nothing was written; the partner sync records them on its next run.`,
  ].join('\n');
}

const USAGE = `Usage: npm run audit:programme-rules -- [--json]

Read-only dry run for #3130 slice D. Lists every programme live in the app
with its promotion-rules state: rules or partner terms that prohibit cashback
first, then changed terms, no rules record, and re-check due. Shows how many
baseline partner_terms records a backfill would write; never writes them.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-programme-rules',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const audit = await runProgrammeRulesAudit(db);
      return parsed.json
        ? JSON.stringify(
            { audit: 'programme-rules', issues: [3130, 3118], ...audit },
            null,
            2,
          )
        : formatProgrammeRulesAudit(audit);
    },
  });
}
