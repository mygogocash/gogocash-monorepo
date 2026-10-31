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
 * WHAT IT REPORTS, by the rule the mint check applies: a card is every Involve
 * row (source `involve` or no source) under one catalogue `offer_id`, and it
 * is refused when any of those rows stores, in `provider_offer_id`, another
 * programme whose own Involve row has `cashback_allowed: false`. The id is
 * read as the mint reads it (`Number()`), so the text '4635' wraps 4635.
 *   - live cards: one line per live row (`isActiveOffer`), because the mint
 *     loads any live row under the card's id (#4414);
 *   - how many hidden cards there are (no live row: Live off, rejected,
 *     pending review, partner unavailable, or flagged themselves); they are
 *     refused if switched back on.
 * The mint can also load a row its own failure circuit hid, for a half-open
 * trial. Such a row counts as hidden here: it is out of browse.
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

/** One live row of a card the mint refuses: the row to flag (#4414). */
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
  // #4414: a card is every Involve row under one offer id, read the way the
  // mint reads it. The card check refuses it when any of those rows wraps a
  // flagged programme, and the mint's live lookup loads any live row under
  // the id. So each live row of such a card is listed (each is a row to
  // flag), and a card with no live row counts once as hidden.
  const rowsByCard = new Map<number, RelinkAuditOfferRow[]>();
  for (const row of input.cards) {
    const cardId = positiveId(row.offer_id);
    if (cardId === null || !isInvolveRow(row)) continue;
    rowsByCard.set(cardId, [...(rowsByCard.get(cardId) ?? []), row]);
  }
  const live: RelinkedFlaggedCard[] = [];
  let hidden = 0;
  for (const [cardId, rows] of rowsByCard) {
    const programmeId = wrappedFlaggedProgramme(rows, cardId, programmes);
    if (programmeId === null) continue;
    const liveRows = rows.filter((row) => isActiveOffer(row));
    if (liveRows.length === 0) {
      hidden += 1;
      continue;
    }
    const programme = programmes.get(programmeId) ?? {};
    for (const row of liveRows) {
      live.push({
        row: maskLast4(row._id),
        offer_id: maskLast4(cardId),
        programme_id: maskLast4(programmeId),
        name: nameOf(row) || '(unnamed)',
        programme_name: nameOf(programme) || '(unnamed)',
      });
    }
  }
  live.sort(
    (a, b) => a.name.localeCompare(b.name) || a.row.localeCompare(b.row),
  );
  return { flagged_programmes: programmes.size, live, hidden };
}

/** The lowest flagged programme any of a card's rows wraps, or null. */
function wrappedFlaggedProgramme(
  rows: readonly RelinkAuditOfferRow[],
  cardId: number,
  programmes: ReadonlyMap<number, RelinkAuditOfferRow>,
): number | null {
  let lowest: number | null = null;
  for (const row of rows) {
    const id = positiveId(row.provider_offer_id);
    if (id === null || id === cardId || !programmes.has(id)) continue;
    if (lowest === null || id < lowest) lowest = id;
  }
  return lowest;
}

export function formatRelinkedFlaggedReport(
  summary: RelinkedFlaggedSummary,
): string {
  return [
    'Relinked Involve cards that wrap a programme marked "Partner allows cashback: No" (#3118) - read-only dry run',
    '',
    `  Flagged Involve programmes: ${summary.flagged_programmes}`,
    `  Live card rows the mint refuses under the #3118 follow-up: ${summary.live.length}`,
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
  const programmeIds = new Set(
    flagged
      .map((row) => positiveId(row.offer_id))
      .filter((id): id is number => id !== null),
  );
  if (programmeIds.size === 0) {
    return summariseRelinkedFlagged({ flagged, cards: [] });
  }
  // #4414: every Involve row that stores a wrapped programme, in any form. The
  // mint reads provider_offer_id with Number(), so the text '4635' wraps 4635,
  // while a Mongo match on the number 4635 never returns that row.
  const wrapping = await offers
    .find(
      { source: { $in: ['involve', null] }, provider_offer_id: { $ne: null } },
      CARD_PROJECTION,
    )
    .toArray();
  const cardIds = [
    ...new Set(
      wrapping.flatMap((row) => {
        const cardId = positiveId(row.offer_id);
        const programmeId = positiveId(row.provider_offer_id);
        return cardId !== null &&
          programmeId !== null &&
          programmeId !== cardId &&
          programmeIds.has(programmeId)
          ? [cardId]
          : [];
      }),
    ),
  ];
  if (cardIds.length === 0) {
    return summariseRelinkedFlagged({ flagged, cards: [] });
  }
  // #4414: every Involve row of those cards, so a card is judged live the way
  // the mint judges it: by any live row under its offer id.
  const cards = await offers
    .find(
      { source: { $in: ['involve', null] }, offer_id: { $in: cardIds } },
      CARD_PROJECTION,
    )
    .toArray();
  return summariseRelinkedFlagged({ flagged, cards });
}

const USAGE = `Usage: npm run audit:relinked-flagged-programmes -- [--json]

Read-only dry run for #3118. Lists the live rows of Involve cards relinked in
place onto a programme marked "Partner allows cashback: No" (the mint refuses
them under the #3118 follow-up) and counts the hidden cards. A wrapped
programme id stored as text counts, as in the mint. Ids are masked to their
last 4 characters. Never writes.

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
