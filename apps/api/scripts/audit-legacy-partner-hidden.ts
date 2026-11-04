/**
 * READ-ONLY report for #3112 follow-up (from #3837): programmes the partner
 * (or an admin) hid before the saved-reason fields existed, so the catalogue
 * auto-return can never bring them back.
 *
 * WHY THIS EXISTS: #3112 S1 saves why a programme was hidden
 * (`partner_hidden_reason`). S2's auto-return only revives rows hidden for
 * `partner_dropped` or `link_paused` (and a closed mint-circuit hide). A row
 * that is `partner_availability: unavailable` with no saved reason — every
 * hide from before that release, and an admin PATCH hide that never wrote
 * one — stays hidden forever. The Tracking health Unhide button still works;
 * this report lists who needs that look, before anyone invents a write.
 *
 * WHAT IT REPORTS:
 *   - every unavailable programme whose `partner_hidden_reason` is missing,
 *     null, blank, or not one of the three saved reasons;
 *   - counts of unavailable programmes that do carry a saved reason (for
 *     scale);
 *   - per-source totals;
 *   - whether each listed row is otherwise admin-live (not disabled, not
 *     pending_review / rejected) so the owner sees which Unhides would put a
 *     brand back in front of members once the hop check passes.
 *
 * Catalogue data only (offer ids, names, sources). Mongo `_id` is masked.
 * Nothing is written; write flags are refused before connecting.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run -s audit:legacy-partner-hidden
 *   npm run -s audit:legacy-partner-hidden -- --json
 */

import 'dotenv/config';

import { PARTNER_HIDDEN_REASONS } from '../src/offer/schemas/offer.schema';
import {
  maskAuditId,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type LegacyHiddenOfferRow = {
  _id?: unknown;
  source?: unknown;
  offer_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
  partner_hidden_reason?: unknown;
  partner_hidden_at?: unknown;
  partner_hidden_was_live?: unknown;
  cashback_allowed?: unknown;
};

export type LegacyHiddenKind = 'no_reason' | 'unknown_reason';

export type LegacyHiddenRow = {
  row: string;
  source: string;
  offer_id: string;
  name: string;
  kind: LegacyHiddenKind;
  /** The raw stored reason when kind is `unknown_reason`; else null. */
  stored_reason: string | null;
  /** Not disabled and not pending_review / rejected. */
  otherwise_live: boolean;
  cashback_allowed: 'yes' | 'no' | 'unanswered';
  was_live_mark: 'true' | 'false' | 'absent';
  hidden_at: string | null;
};

export type LegacyHiddenSummary = {
  unavailable_total: number;
  with_saved_reason: number;
  legacy: LegacyHiddenRow[];
  by_source: Record<string, number>;
};

const SAVED_REASONS = new Set<string>(PARTNER_HIDDEN_REASONS);

const PROJECTION = {
  _id: 1,
  source: 1,
  offer_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  disabled: 1,
  status: 1,
  partner_availability: 1,
  partner_hidden_reason: 1,
  partner_hidden_at: 1,
  partner_hidden_was_live: 1,
  cashback_allowed: 1,
} as const;

/**
 * True when the auto-return (and any future reason-based tool) cannot classify
 * this hide. Missing / null / blank, or a string outside the three saved
 * reasons.
 */
export function isLegacyPartnerHiddenReason(reason: unknown): boolean {
  if (reason === undefined || reason === null) return true;
  if (typeof reason !== 'string') return true;
  const trimmed = reason.trim();
  if (trimmed.length === 0) return true;
  return !SAVED_REASONS.has(trimmed);
}

export function classifyLegacyHiddenReason(
  reason: unknown,
): { kind: LegacyHiddenKind; stored_reason: string | null } {
  if (reason === undefined || reason === null) {
    return { kind: 'no_reason', stored_reason: null };
  }
  if (typeof reason !== 'string') {
    return { kind: 'unknown_reason', stored_reason: String(reason) };
  }
  const trimmed = reason.trim();
  if (trimmed.length === 0) {
    return { kind: 'no_reason', stored_reason: null };
  }
  if (SAVED_REASONS.has(trimmed)) {
    // Caller must not pass a saved reason; defensive for tests.
    return { kind: 'unknown_reason', stored_reason: trimmed };
  }
  return { kind: 'unknown_reason', stored_reason: trimmed };
}

function sourceOf(row: LegacyHiddenOfferRow): string {
  if (row.source === undefined || row.source === null || row.source === '') {
    return 'involve';
  }
  return String(row.source);
}

function nameOf(row: LegacyHiddenOfferRow): string {
  return String(row.offer_name_display || row.offer_name || '').trim();
}

function offerIdOf(row: LegacyHiddenOfferRow): string {
  if (row.offer_id === undefined || row.offer_id === null) return '(none)';
  return String(row.offer_id);
}

function otherwiseLive(row: LegacyHiddenOfferRow): boolean {
  if (row.disabled === true) return false;
  const status =
    typeof row.status === 'string' ? row.status.trim().toLowerCase() : '';
  if (status === 'pending_review' || status === 'rejected') return false;
  return true;
}

function cashbackLabel(
  value: unknown,
): LegacyHiddenRow['cashback_allowed'] {
  if (value === true) return 'yes';
  if (value === false) return 'no';
  return 'unanswered';
}

function wasLiveLabel(
  value: unknown,
): LegacyHiddenRow['was_live_mark'] {
  if (value === true) return 'true';
  if (value === false) return 'false';
  return 'absent';
}

function hiddenAtIso(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return null;
}

export function summariseLegacyPartnerHidden(input: {
  unavailable: readonly LegacyHiddenOfferRow[];
}): LegacyHiddenSummary {
  const by_source: Record<string, number> = {};
  const legacy: LegacyHiddenRow[] = [];
  let with_saved_reason = 0;

  for (const row of input.unavailable) {
    if (row.partner_availability !== 'unavailable') continue;
    const source = sourceOf(row);
    by_source[source] = (by_source[source] ?? 0) + 1;

    if (!isLegacyPartnerHiddenReason(row.partner_hidden_reason)) {
      with_saved_reason += 1;
      continue;
    }

    const { kind, stored_reason } = classifyLegacyHiddenReason(
      row.partner_hidden_reason,
    );
    legacy.push({
      row: maskAuditId(row._id),
      source,
      offer_id: offerIdOf(row),
      name: nameOf(row) || '(unnamed)',
      kind,
      stored_reason,
      otherwise_live: otherwiseLive(row),
      cashback_allowed: cashbackLabel(row.cashback_allowed),
      was_live_mark: wasLiveLabel(row.partner_hidden_was_live),
      hidden_at: hiddenAtIso(row.partner_hidden_at),
    });
  }

  legacy.sort(
    (a, b) =>
      a.source.localeCompare(b.source) ||
      a.name.localeCompare(b.name) ||
      a.offer_id.localeCompare(b.offer_id) ||
      a.row.localeCompare(b.row),
  );

  return {
    unavailable_total: input.unavailable.filter(
      (row) => row.partner_availability === 'unavailable',
    ).length,
    with_saved_reason,
    legacy,
    by_source,
  };
}

export function formatLegacyPartnerHiddenReport(
  summary: LegacyHiddenSummary,
): string {
  const otherwiseLiveCount = summary.legacy.filter(
    (row) => row.otherwise_live,
  ).length;
  const sourceLines = Object.entries(summary.by_source)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([source, count]) => `    ${source}: ${count}`);

  const lines = [
    'Programmes hidden with no saved reason — never auto-returned (#3112) - read-only',
    '',
    `  Unavailable programmes: ${summary.unavailable_total}`,
    `  With a saved hide reason (auto-return can see them): ${summary.with_saved_reason}`,
    `  Legacy / no usable reason (listed below): ${summary.legacy.length}`,
    `  Of those, otherwise admin-live (Unhide would serve members): ${otherwiseLiveCount}`,
    '',
    '  Unavailable by source:',
    ...(sourceLines.length > 0 ? sourceLines : ['    (none)']),
    '',
  ];

  if (summary.legacy.length === 0) {
    lines.push('  None. Every unavailable programme has a saved reason.', '');
  } else {
    lines.push('  Legacy rows:');
    for (const row of summary.legacy) {
      const reasonBit =
        row.kind === 'no_reason'
          ? 'no_reason'
          : `unknown_reason=${row.stored_reason ?? ''}`;
      lines.push(
        `    ${row.source}:${row.offer_id} ${row.name} row ${row.row} — ${reasonBit}; ` +
          `otherwise_live=${row.otherwise_live ? 'yes' : 'no'}; ` +
          `cashback=${row.cashback_allowed}; was_live=${row.was_live_mark}` +
          (row.hidden_at ? `; hidden_at=${row.hidden_at}` : ''),
      );
    }
    lines.push('');
  }

  lines.push(
    '  Next step: open Brands › Tracking liveness and Unhide a row only after',
    '  confirming its link opens the shop. Auto-return will not revive these.',
    '  Mongo _id values show their last 6 characters only. Nothing was written.',
  );
  return lines.join('\n');
}

/**
 * Mongo filter: unavailable, and the reason field is missing, null, blank, or
 * outside the three saved reasons. Kept as data so the run and the tests agree.
 */
export const LEGACY_PARTNER_HIDDEN_FILTER = {
  partner_availability: 'unavailable',
  $or: [
    { partner_hidden_reason: { $exists: false } },
    { partner_hidden_reason: null },
    { partner_hidden_reason: '' },
    { partner_hidden_reason: { $nin: [...PARTNER_HIDDEN_REASONS] } },
  ],
} as const;

const UNAVAILABLE_FILTER = {
  partner_availability: 'unavailable',
} as const;

export async function runLegacyPartnerHiddenAudit(
  db: ReadOnlyAuditDb,
): Promise<LegacyHiddenSummary> {
  const offers = db.collection('offers');
  // One pass over every unavailable row keeps the "with saved reason" count
  // honest without a second query shape to maintain.
  const unavailable = await offers
    .find(UNAVAILABLE_FILTER, PROJECTION)
    .toArray();
  return summariseLegacyPartnerHidden({ unavailable });
}

const USAGE = `Usage: npm run audit:legacy-partner-hidden -- [--json]

Read-only report for #3112. Lists programmes that are partner-unavailable with
no usable saved hide reason (pre-release hides and admin hides that never
wrote one). Those rows never auto-return; use Tracking liveness Unhide after
confirming the shop link. Mongo _id values are masked. Never writes.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-legacy-partner-hidden',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const summary = await runLegacyPartnerHiddenAudit(db);
      return parsed.json
        ? JSON.stringify(
            {
              audit: 'legacy-partner-hidden',
              issues: [3112],
              ...summary,
            },
            null,
            2,
          )
        : formatLegacyPartnerHiddenReport(summary);
    },
  });
}
