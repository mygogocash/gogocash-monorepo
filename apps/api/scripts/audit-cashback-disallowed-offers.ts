/**
 * READ-ONLY dry run for #2874 / #3118: which partner programmes that do not
 * allow cashback are still served or mintable in the app.
 *
 * WHY THIS EXISTS: Involve 5030 (Shopee TH - KOL) is approved for us for
 * Social Media only; cashback is not allowed. #3118 reports five more live
 * programmes whose Involve rules list cashback or loyalty sites as prohibited.
 * The API keeps any offer with `cashback_allowed: false` out of browse, the
 * home feed, compare and every mint lookup (`src/offer/cashback-allowed.ts`).
 * The flag is data, and the owner sets it. This script shows what setting it
 * would change and whether it has been set, before and after.
 *
 * WHAT IT REPORTS, per programme on the known list (`KNOWN_CASHBACK_DISALLOWED_
 * PROGRAMMES`, plus any `--offer=<source>:<id>`) and every row already flagged:
 *   - guarded           `cashback_allowed: false` is set; the guard applies.
 *   - live_unflagged    not flagged and live (shown in the app, can mint).
 *   - hidden_unflagged  not flagged, hidden now (Live off / rejected / partner
 *                       unavailable); switching it back on would bring it back.
 *   - not_found         no offer row for that source + id.
 * plus manual links (`source: 'manual'`) whose `provider_offer_id` wraps one of
 * those Involve programmes, and purchase counts by status on each programme
 * (the "what happens to the pending conversions" decision).
 *
 * It prints the exact mongosh command the owner would run for each unflagged
 * row, keyed by `_id` so a legacy row with no `source` is still matched. It
 * never runs it: there is no write path, and write flags are refused. Rows
 * reported but not yet confirmed on the partner's live offer page (#3118) are
 * listed separately: confirm first, then flag.
 *
 * Prints catalogue data only (offer ids, names, counts). No member data.
 *
 * Usage (production: a READ-ONLY user):
 *   MONGO_URI='<read-only uri>' npm run audit:cashback-disallowed-offers
 *   npm run audit:cashback-disallowed-offers -- --offer=involve:5030 --json
 */

import 'dotenv/config';

import { canonicalConversionStatus } from '../src/common/conversion-status';
import {
  isCashbackAllowedOffer,
  KNOWN_CASHBACK_DISALLOWED_PROGRAMMES,
  type CashbackRestrictedProgramme,
} from '../src/offer/cashback-allowed';
import {
  ReadOnlyAuditUsageError,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

export type AuditOfferRow = {
  _id?: unknown;
  source?: unknown;
  offer_id?: unknown;
  offer_name?: unknown;
  offer_name_display?: unknown;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
  cashback_allowed?: unknown;
  provider_offer_id?: unknown;
};

export type AuditConversionRow = {
  source?: unknown;
  offer_id?: unknown;
  conversion_status?: unknown;
};

export type DisallowedState =
  'guarded' | 'live_unflagged' | 'hidden_unflagged' | 'not_found';

export type DisallowedRow = {
  source: string;
  offer_id: number;
  /** Hex `_id` of the offer row, for the owner command. Null when absent. */
  row_id: string | null;
  name: string;
  known: boolean;
  confirmed: boolean;
  evidence: string | null;
  state: DisallowedState;
  /** Live by the rest of ACTIVE_OFFER_FILTER (ignoring the new flag). */
  live: boolean;
  cashback_allowed: 'false' | 'true' | 'unset';
  conversions_by_status: Record<string, number>;
};

export type ManualWrapperRow = {
  offer_id: number;
  row_id: string | null;
  name: string;
  provider_offer_id: number;
  /** Whether the wrapped Involve programme is a confirmed restriction. */
  confirmed: boolean;
  state: DisallowedState;
  live: boolean;
};

export type CashbackDisallowedSummary = {
  rows: DisallowedRow[];
  manual_wrappers: ManualWrapperRow[];
  /** A confirmed programme (or a wrapper of one) is still unflagged. */
  action_needed: boolean;
  /** A reported, unconfirmed programme (#3118) is still unflagged. */
  confirmation_needed: boolean;
};

const normSource = (value: unknown) =>
  value === undefined || value === null ? 'involve' : String(value);
const key = (source: unknown, offerId: unknown) =>
  `${normSource(source)}:${Number(offerId)}`;

/** `ACTIVE_OFFER_FILTER` without the cashback clause, in memory. */
function isLiveIgnoringCashbackFlag(offer: AuditOfferRow): boolean {
  return (
    offer.disabled !== true &&
    offer.status !== 'pending_review' &&
    offer.status !== 'rejected' &&
    offer.partner_availability !== 'unavailable'
  );
}

function stateOf(offer: AuditOfferRow | undefined): DisallowedState {
  if (!offer) return 'not_found';
  if (!isCashbackAllowedOffer(offer)) return 'guarded';
  return isLiveIgnoringCashbackFlag(offer)
    ? 'live_unflagged'
    : 'hidden_unflagged';
}

function flagOf(offer: AuditOfferRow | undefined): 'false' | 'true' | 'unset' {
  if (offer?.cashback_allowed === false) return 'false';
  if (offer?.cashback_allowed === true) return 'true';
  return 'unset';
}

function nameOf(offer: AuditOfferRow | undefined, fallback: string): string {
  return String(offer?.offer_name_display || offer?.offer_name || fallback);
}

/** A 24-hex ObjectId string, or null: only that is safe to print as code. */
function rowIdOf(offer: AuditOfferRow | undefined): string | null {
  const id = offer?._id === undefined ? '' : String(offer._id);
  return /^[0-9a-f]{24}$/i.test(id) ? id.toLowerCase() : null;
}

const isUnflagged = (state: DisallowedState) =>
  state === 'live_unflagged' || state === 'hidden_unflagged';

export function summariseCashbackDisallowed(input: {
  known: readonly CashbackRestrictedProgramme[];
  offers: readonly AuditOfferRow[];
  manualOffers: readonly AuditOfferRow[];
  conversions: readonly AuditConversionRow[];
}): CashbackDisallowedSummary {
  const offersByKey = new Map<string, AuditOfferRow>();
  for (const offer of input.offers) {
    const k = key(offer.source, offer.offer_id);
    if (!offersByKey.has(k)) offersByKey.set(k, offer);
  }
  const statusCounts = new Map<string, Record<string, number>>();
  for (const conversion of input.conversions) {
    const k = key(conversion.source, conversion.offer_id);
    const bucket = statusCounts.get(k) ?? {};
    const status = canonicalConversionStatus(conversion.conversion_status);
    bucket[status] = (bucket[status] ?? 0) + 1;
    statusCounts.set(k, bucket);
  }

  const rows: DisallowedRow[] = [];
  const seen = new Set<string>();
  const push = (
    source: string,
    offerId: number,
    known: CashbackRestrictedProgramme | undefined,
  ) => {
    const k = key(source, offerId);
    if (seen.has(k)) return;
    seen.add(k);
    const offer = offersByKey.get(k);
    rows.push({
      source,
      offer_id: offerId,
      row_id: rowIdOf(offer),
      name: nameOf(offer, known?.label ?? ''),
      known: Boolean(known),
      // A row someone already flagged is treated as decided.
      confirmed: known ? known.confirmed : true,
      evidence: known?.evidence ?? null,
      state: stateOf(offer),
      live: offer ? isLiveIgnoringCashbackFlag(offer) : false,
      cashback_allowed: flagOf(offer),
      conversions_by_status: statusCounts.get(k) ?? {},
    });
  };
  for (const programme of input.known) {
    push(programme.source, programme.offer_id, programme);
  }
  for (const offer of input.offers) {
    if (offer.cashback_allowed === false) {
      push(normSource(offer.source), Number(offer.offer_id), undefined);
    }
  }

  // A manual link wraps a partner programme through provider_offer_id (Involve
  // ids). Its activation is refused while that programme is flagged (#3118);
  // flag it too so it also leaves browse.
  const involveRows = new Map(
    rows
      .filter((row) => row.source === 'involve')
      .map((row) => [row.offer_id, row]),
  );
  const manual_wrappers: ManualWrapperRow[] = input.manualOffers
    .filter((offer) => involveRows.has(Number(offer.provider_offer_id)))
    .map((offer) => ({
      offer_id: Number(offer.offer_id),
      row_id: rowIdOf(offer),
      name: nameOf(offer, ''),
      provider_offer_id: Number(offer.provider_offer_id),
      confirmed: involveRows.get(Number(offer.provider_offer_id))!.confirmed,
      state: stateOf(offer),
      live: isLiveIgnoringCashbackFlag(offer),
    }));

  const pending = [
    ...rows.map((row) => ({ confirmed: row.confirmed, state: row.state })),
    ...manual_wrappers.map((row) => ({
      confirmed: row.confirmed,
      state: row.state,
    })),
  ].filter((row) => isUnflagged(row.state));
  return {
    rows,
    manual_wrappers,
    action_needed: pending.some((row) => row.confirmed),
    confirmation_needed: pending.some((row) => !row.confirmed),
  };
}

const STATE_LABEL: Record<DisallowedState, string> = {
  guarded: 'guarded (cashback_allowed=false)',
  live_unflagged: 'LIVE IN APP - not flagged',
  hidden_unflagged: 'hidden now - not flagged (returns if switched on)',
  not_found: 'no offer row',
};

/** The owner's mongosh command. Printed, never run. */
export function ownerCommand(
  rowId: string | null,
  label: string,
): string | null {
  if (!rowId) return null;
  return `db.offers.updateOne({ _id: ObjectId('${rowId}') }, { $set: { cashback_allowed: false } }) // ${label}`;
}

export function formatCashbackDisallowedReport(
  summary: CashbackDisallowedSummary,
): string {
  const lines = [
    'Programmes where the partner does not allow cashback (#2874, #3118) - read-only dry run',
    '',
  ];
  for (const row of summary.rows) {
    const counts = Object.entries(row.conversions_by_status)
      .map(([status, count]) => `${status} ${count}`)
      .join(', ');
    const tag = row.known
      ? row.confirmed
        ? ' [known, confirmed]'
        : ' [reported, NOT confirmed]'
      : '';
    lines.push(
      `  ${row.source}:${row.offer_id} ${row.name || '(unnamed)'}${tag}`,
      `    state: ${STATE_LABEL[row.state]}; cashback_allowed=${row.cashback_allowed}`,
      `    purchases on this programme: ${counts || 'none'}`,
    );
  }
  if (summary.manual_wrappers.length) {
    lines.push('', '  Manual links wrapping one of these programmes:');
    for (const row of summary.manual_wrappers) {
      lines.push(
        `    manual:${row.offer_id} ${row.name || '(unnamed)'} -> involve ${row.provider_offer_id}: ${STATE_LABEL[row.state]}`,
      );
    }
  }

  type Todo = { confirmed: boolean; command: string | null; label: string };
  const todo: Todo[] = [
    ...summary.rows
      .filter((row) => isUnflagged(row.state))
      .map((row) => ({
        confirmed: row.confirmed,
        label: `${row.source}:${row.offer_id} ${row.name}`.trim(),
        command: ownerCommand(
          row.row_id,
          `${row.source}:${row.offer_id} ${row.name}`.trim(),
        ),
      })),
    ...summary.manual_wrappers
      .filter((row) => isUnflagged(row.state))
      .map((row) => ({
        confirmed: row.confirmed,
        label: `manual:${row.offer_id} ${row.name}`.trim(),
        command: ownerCommand(
          row.row_id,
          `manual:${row.offer_id} -> involve ${row.provider_offer_id}`,
        ),
      })),
  ];
  const print = (item: Todo) =>
    item.command
      ? `    ${item.command}`
      : `    ${item.label}: no readable _id on the row; look it up in admin before flagging`;
  const now = todo.filter((item) => item.confirmed);
  const later = todo.filter((item) => !item.confirmed);

  lines.push('');
  if (todo.length === 0) {
    lines.push(
      '  Nothing to flag: every listed programme is guarded or absent.',
    );
    return lines.join('\n');
  }
  if (now.length) {
    lines.push(
      '  Owner commands (mongosh, production primary; NOT run by this script):',
      ...now.map(print),
    );
  }
  if (later.length) {
    lines.push(
      '  Reported but not confirmed (#3118). Confirm on the partner offer page first; NOT run by this script:',
      ...later.map(print),
    );
  }
  lines.push(
    '  Then re-run this script: each flagged row should read "guarded".',
  );
  return lines.join('\n');
}

const OFFER_PROJECTION = {
  _id: 1,
  source: 1,
  offer_id: 1,
  offer_name: 1,
  offer_name_display: 1,
  disabled: 1,
  status: 1,
  partner_availability: 1,
  cashback_allowed: 1,
  provider_offer_id: 1,
} as const;

export async function runCashbackDisallowedAudit(
  db: ReadOnlyAuditDb,
  options: { known: readonly CashbackRestrictedProgramme[] },
): Promise<CashbackDisallowedSummary> {
  const offers = db.collection('offers');
  const partnerRows = await offers
    .find(
      {
        source: { $ne: 'manual' },
        $or: [
          { cashback_allowed: false },
          ...options.known.map((programme) => ({
            offer_id: programme.offer_id,
            ...(programme.source === 'involve'
              ? { source: { $in: ['involve', null] } }
              : { source: programme.source }),
          })),
        ],
      },
      OFFER_PROJECTION,
    )
    .toArray();
  const involveIds = [
    ...new Set(
      [
        ...options.known.filter((p) => p.source === 'involve'),
        ...partnerRows.filter((row) => normSource(row.source) === 'involve'),
      ].map((row) => Number(row.offer_id)),
    ),
  ];
  const manualRows = await offers
    .find(
      {
        source: 'manual',
        $or: [
          { cashback_allowed: false },
          { provider_offer_id: { $in: involveIds } },
        ],
      },
      OFFER_PROJECTION,
    )
    .toArray();
  const ids = [
    ...new Set([
      ...options.known.map((p) => p.offer_id),
      ...partnerRows.map((row) => Number(row.offer_id)),
    ]),
  ];
  const conversions = ids.length
    ? await db
        .collection('conversions')
        .find(
          { offer_id: { $in: ids } },
          { source: 1, offer_id: 1, conversion_status: 1 },
        )
        .toArray()
    : [];
  return summariseCashbackDisallowed({
    known: options.known,
    offers: partnerRows,
    manualOffers: manualRows,
    conversions,
  });
}

/** `--offer=involve:5030` -> a programme to check beyond the known list. */
export function parseOfferOption(value: string): CashbackRestrictedProgramme {
  const match = /^([a-z]+):(\d+)$/.exec(value.trim());
  if (!match) {
    throw new ReadOnlyAuditUsageError(
      `--offer must look like involve:5030, got ${value}`,
    );
  }
  return {
    source: match[1],
    offer_id: Number(match[2]),
    label: '',
    evidence: 'passed on the command line',
    // The operator named it, so it is treated as decided.
    confirmed: true,
  };
}

const USAGE = `Usage: npm run audit:cashback-disallowed-offers -- [--offer=<source>:<id> ...] [--json]

Read-only dry run for #2874 / #3118. Lists partner programmes that do not
allow cashback (the known list plus --offer), whether each is guarded by
cashback_allowed=false, live in the app, or hidden-but-unflagged; manual links
wrapping them; and purchase counts by status. Prints the owner's mongosh
command for each unflagged row; never runs it.

Requires MONGO_URI (use a read-only user). Exit codes: 0 ok, 1 runtime error,
2 usage/config.`;

if (require.main === module) {
  void runReadOnlyAuditCli({
    name: 'audit-cashback-disallowed-offers',
    argv: process.argv.slice(2),
    usage: USAGE,
    valueOptions: ['offer'],
    validate: (parsed) =>
      void (parsed.values.offer ?? []).map(parseOfferOption),
    run: async (db, parsed) => {
      const known = [
        ...KNOWN_CASHBACK_DISALLOWED_PROGRAMMES,
        ...(parsed.values.offer ?? []).map(parseOfferOption),
      ];
      const summary = await runCashbackDisallowedAudit(db, { known });
      return parsed.json
        ? JSON.stringify(
            {
              audit: 'cashback-disallowed-offers',
              issues: [2874, 3118],
              ...summary,
            },
            null,
            2,
          )
        : formatCashbackDisallowedReport(summary);
    },
  });
}
