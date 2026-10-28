/**
 * READ-ONLY dry run for #3118 (follow-up from the fresh review of #4346,
 * 28 Oct 2026): which live Involve cards were relinked in place onto a
 * programme marked "Partner allows cashback: No".
 *
 * WHY THIS EXISTS: an in-place relink keeps a card's catalogue `offer_id` and
 * stores the live Involve programme in `provider_offer_id`
 * (src/involve/involve-tracking-identity-relink.ts), and the mint earns on
 * that programme. The mint, the cached-link reads and GoGoTrack now refuse
 * such a card when the wrapped programme's own row says No, even when the
 * card's row does not (`assertInvolveCardAllowsCashback`,
 * src/offer/cashback-allowed.ts). This lists the live cards that rule
 * refuses, so the owner sees what members lose before and after it ships.
 *
 * WHAT IT REPORTS: every Involve card (source `involve` or no source) whose
 * `provider_offer_id` names another programme whose own Involve row has
 * `cashback_allowed: false`, the same rule as the mint check:
 *   - live cards (`isActiveOffer`), one line each;
 *   - how many hidden ones there are (Live off, rejected, pending review,
 *     partner unavailable, or flagged themselves); they are refused if
 *     switched back on.
 * Every id is masked to its last 4 characters. Names are catalogue data and
 * are printed in full. No member data is read.
 *
 * It only reads (projected `find` through read-only-audit-cli.ts); there is
 * no write path, and write flags are refused before connecting.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run -s audit:relinked-flagged-programmes
 *   npm run -s audit:relinked-flagged-programmes -- --json
 */

import 'dotenv/config';

import { isActiveOffer } from '../src/offer/active-offer-filter';
import {
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type RelinkAuditOfferRow = {
  _id?: unknown;
  source?: unknown;
  offer_id?: unknown;
  provider_offer_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
  cashback_allowed?: unknown;
};

export type RelinkedFlaggedCard = {
  row: string;
  offer_id: string;
  programme_id: string;
  name: string;
  programme_name: string;
};

export type RelinkedFlaggedSummary = {
  flagged_programmes: number;
  live: RelinkedFlaggedCard[];
  hidden: number;
};

/** The last 4 characters of an id, so the output can be pasted into a ticket. */
export function maskLast4(value: unknown): string {
  const raw = value === undefined || value === null ? '' : String(value);
  return raw.length <= 4 ? raw : `...${raw.slice(-4)}`;
}

function positiveId(value: unknown): number | null {
  const id = typeof value === 'number' ? value : Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** Legacy rows with no `source` are Involve, as in the mint lookup. */
function isInvolveRow(row: RelinkAuditOfferRow): boolean {
  return (
    row.source === undefined || row.source === null || row.source === 'involve'
  );
}

function nameOf(row: RelinkAuditOfferRow): string {
  return String(row.offer_name_display || row.offer_name || '').trim();
}

export function summariseRelinkedFlagged(input: {
  flagged: readonly RelinkAuditOfferRow[];
  cards: readonly RelinkAuditOfferRow[];
}): RelinkedFlaggedSummary {
  const programmes = new Map<number, RelinkAuditOfferRow>();
  for (const row of input.flagged) {
    const id = positiveId(row.offer_id);
    if (id === null || !isInvolveRow(row) || row.cashback_allowed !== false) {
      continue;
    }
    if (!programmes.has(id)) programmes.set(id, row);
  }
  const live: RelinkedFlaggedCard[] = [];
  let hidden = 0;
  for (const card of input.cards) {
    if (!isInvolveRow(card)) continue;
    const programmeId = positiveId(card.provider_offer_id);
    if (programmeId === null || programmeId === positiveId(card.offer_id)) {
      continue;
    }
    const programme = programmes.get(programmeId);
    if (!programme) continue;
    if (!isActiveOffer(card)) {
      hidden += 1;
      continue;
    }
    live.push({
      row: maskLast4(card._id),
      offer_id: maskLast4(card.offer_id),
      programme_id: maskLast4(programmeId),
      name: nameOf(card) || '(unnamed)',
      programme_name: nameOf(programme) || '(unnamed)',
    });
  }
  live.sort(
    (a, b) => a.name.localeCompare(b.name) || a.row.localeCompare(b.row),
  );
  return { flagged_programmes: programmes.size, live, hidden };
}

export function formatRelinkedFlaggedReport(
  summary: RelinkedFlaggedSummary,
): string {
  return [
    'Relinked Involve cards that wrap a programme marked "Partner allows cashback: No" (#3118) - read-only dry run',
    '',
    `  Flagged Involve programmes: ${summary.flagged_programmes}`,
    `  Live cards the mint refuses under the #3118 follow-up: ${summary.live.length}`,
    ...summary.live.map(
      (card) =>
        `    row ${card.row} card ${card.offer_id} ${card.name} -> programme ${card.programme_id} ${card.programme_name}`,
    ),
    `  Hidden cards that wrap a flagged programme (refused if switched back on): ${summary.hidden}`,
    '',
    '  Ids show their last 4 characters only. Nothing was written.',
  ].join('\n');
}

const FLAGGED_PROJECTION = {
  _id: 1,
  source: 1,
  offer_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  cashback_allowed: 1,
} as const;

const CARD_PROJECTION = {
  _id: 1,
  source: 1,
  offer_id: 1,
  provider_offer_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  disabled: 1,
  status: 1,
  partner_availability: 1,
  cashback_allowed: 1,
} as const;

export async function runRelinkedFlaggedAudit(
  db: ReadOnlyAuditDb,
): Promise<RelinkedFlaggedSummary> {
  const offers = db.collection('offers');
  const flagged = await offers
    .find(
      { source: { $in: ['involve', null] }, cashback_allowed: false },
      FLAGGED_PROJECTION,
    )
    .toArray();
  const programmeIds = [
    ...new Set(
      flagged
        .map((row) => positiveId(row.offer_id))
        .filter((id): id is number => id !== null),
    ),
  ];
  if (programmeIds.length === 0) {
    return summariseRelinkedFlagged({ flagged, cards: [] });
  }
  const cards = await offers
    .find(
      {
        source: { $in: ['involve', null] },
        provider_offer_id: { $in: programmeIds },
      },
      CARD_PROJECTION,
    )
    .toArray();
  return summariseRelinkedFlagged({ flagged, cards });
}

const USAGE = `Usage: npm run audit:relinked-flagged-programmes -- [--json]

Read-only dry run for #3118. Lists the live Involve cards that were relinked
in place onto a programme marked "Partner allows cashback: No" (the mint
refuses them under the #3118 follow-up) and counts the hidden ones. Ids are
masked to their last 4 characters. Never writes.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-relinked-flagged-programmes',
    argv: process.argv.slice(2),
    usage: USAGE,
    run: async (db, parsed) => {
      const summary = await runRelinkedFlaggedAudit(db);
      return parsed.json
        ? JSON.stringify(
            {
              audit: 'relinked-flagged-programmes',
              issues: [3118],
              ...summary,
            },
            null,
            2,
          )
        : formatRelinkedFlaggedReport(summary);
    },
  });
}
