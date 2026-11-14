import { cutMoneyToMinor } from '@gogocash/contracts';

import { bangkokDayRange } from '../common/bangkok-calendar';
import { isRejectedConversionStatus } from '../common/conversion-status';
import { partnerStatusWord } from '../common/partner-paid';
import { QUARANTINE_STATUS } from './postback-attribution';

/**
 * #4157: a read-only, counts-only census of the rows held as
 * `activation_receipt_unresolved`: how many carry a legacy MyCashback tag
 * (`tmn.` plus the member's phone) and how many of those tags belong to a
 * current account. `CensusDb` is the shared read-only facade's shape (a
 * projected `find`), so no write is reachable. Tags carry phone numbers, so
 * the report holds counts under fixed keys (words, `YYYY-MM` months, currency
 * codes), never a tag or an `_id`.
 *
 * - A held row takes no `partner_status` (`recordPartnerStatus` skips it). The
 *   partner's word is in `raw.original_conversion_status` only on a row held
 *   once: each further hold copies the status it finds, which is already
 *   `quarantined`. A legacy `tmn.` row is held three times (activation,
 *   attribution, activation again), so the row stores no partner status at
 *   all. The census counts such a row, and a row with no word, as
 *   `not_stored` (never `other`), reports the `tmn.` ones as
 *   `tmn.status_not_stored_rows`, and says beside the approved-or-paid money
 *   line that it cannot be computed from the database. It answers only what
 *   the database holds.
 * - Months are UTC (the cohort floor's calendar). The createdAt split is Bangkok.
 * - Money is whole minor units, cut and never rounded (#3106). An unreadable
 *   payout counts as 0, as it does in the wallet sums.
 * - Linked: a user lists the account in `mycashback_linked_ids` (#810).
 */
export const HELD_FILTER = {
  conversion_status: QUARANTINE_STATUS,
  // What conversion-ingest.service.ts writes for an unresolved `aff_sub2`.
  flag_reason: 'activation_receipt_unresolved',
} as const;
/** 28 Oct 2026 00:00 Bangkok, the Plan's split of `createdAt`. */
const CUTOFF = bangkokDayRange('2026-10-28', '2026-10-28').start;
// `_id: 0`: the held rows are read without their ids.
const HELD_PROJECTION: Record<string, 0 | 1> = {
  _id: 0,
  aff_sub1: 1,
  'raw.original_conversion_status': 1,
  datetime_conversion: 1,
  createdAt: 1,
  payout: 1,
  currency: 1,
};

type CensusRow = Record<string, unknown>;
type Counts = Record<string, number>;

/** The only database call the census makes. Nothing here writes. */
export type CensusDb = {
  collection(name: string): {
    find(
      filter: Record<string, unknown>,
      projection: Record<string, 0 | 1>,
    ): { toArray(): Promise<CensusRow[]> };
  };
};

const tagOf = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';

/** The shape of an `aff_sub1` tag. The tag itself is never returned. */
export function classifyTagShape(value: unknown) {
  const tag = tagOf(value);
  if (tag === '') return 'blank';
  if (/^tmn\.\d{11}$/.test(tag)) return 'tmn_11_digits';
  if (/^[a-z]+\.\d{11}$/.test(tag)) return 'other_letters_11_digits';
  return /^user_id:./.test(tag) ? 'user_id_form' : 'other';
}

function partnerStatusOf(row: CensusRow) {
  const raw = row.raw as { original_conversion_status?: unknown } | null;
  const word = partnerStatusWord(raw?.original_conversion_status);
  // `quarantined` is the hold's own status, not the partner's word.
  if (word === undefined || word === QUARANTINE_STATUS) return 'not_stored';
  if (word === 'approved' || word === 'paid' || word === 'pending') return word;
  return isRejectedConversionStatus(word) ? 'rejected' : 'other';
}

const dateOf = (value: unknown) =>
  value instanceof Date && Number.isFinite(value.getTime()) ? value : null;

const monthOf = (value: unknown) =>
  dateOf(value)?.toISOString().slice(0, 7) ?? 'unknown';

function periodOf(value: unknown) {
  const date = dateOf(value);
  if (date === null) return 'unknown';
  return date.getTime() < CUTOFF.getTime() ? 'before_cutoff' : 'from_cutoff';
}

function currencyOf(value: unknown) {
  const code = String(value ?? '')
    .trim()
    .toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : 'other';
}

const bump = (counts: Counts, key: string, by = 1) => {
  counts[key] = (counts[key] ?? 0) + by;
};

const notStoredNote = (notStored: number, tmnRows: number) =>
  `The partner status is not stored for ${notStored} of ${tmnRows} tmn rows, so the approved or paid money line cannot be computed from the database. It counts only the rows that store one.`;

const sorted = (counts: Counts) =>
  Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)),
  );

function distinctTmnTags(rows: readonly CensusRow[]) {
  const tags = rows.map((row) => tagOf(row.aff_sub1));
  return [
    ...new Set(tags.filter((t) => classifyTagShape(t) === 'tmn_11_digits')),
  ];
}

/** `links`: tags found in `usermycashbacks.buyerId`, and the ones a user links. */
export function buildCensusReport(
  rows: readonly CensusRow[],
  links: { found: ReadonlySet<string>; linked: ReadonlySet<string> },
) {
  const periods: Counts = { before_cutoff: 0, from_cutoff: 0, unknown: 0 };
  const shapes: Counts = {
    tmn_11_digits: 0,
    other_letters_11_digits: 0,
    user_id_form: 0,
    blank: 0,
    other: 0,
  };
  const cells: Counts = {};
  const confirmed: Counts = {};
  let tmnNotStored = 0;
  for (const row of rows) {
    const tag = tagOf(row.aff_sub1);
    const shape = classifyTagShape(tag);
    const status = partnerStatusOf(row);
    const period = periodOf(row.createdAt);
    bump(shapes, shape);
    bump(periods, period);
    bump(cells, `${period}/${monthOf(row.datetime_conversion)}/${status}`);
    const isTmn = shape === 'tmn_11_digits';
    if (isTmn && status === 'not_stored') tmnNotStored += 1;
    const approvedOrPaid = status === 'approved' || status === 'paid';
    if (isTmn && approvedOrPaid) {
      const state = links.linked.has(tag) ? 'linked' : 'unlinked';
      const payout = `${state} payout_minor ${currencyOf(row.currency)}`;
      bump(confirmed, `${state} rows`);
      bump(confirmed, payout, cutMoneyToMinor(Number(row.payout)));
    }
  }
  const tags = distinctTmnTags(rows);
  return {
    total: rows.length,
    created_cutoff: CUTOFF.toISOString(),
    by_created_period: periods,
    by_period_month_status: sorted(cells),
    by_tag_shape: shapes,
    tmn: {
      distinct_tags: tags.length,
      distinct_tags_found: tags.filter((tag) => links.found.has(tag)).length,
      distinct_tags_linked: tags.filter((tag) => links.linked.has(tag)).length,
      // Beside the money line: while this is above 0, an empty line is not a zero.
      status_not_stored_rows: tmnNotStored,
      approved_or_paid: sorted(confirmed),
      ...(tmnNotStored > 0
        ? {
            approved_or_paid_note: notStoredNote(
              tmnNotStored,
              shapes.tmn_11_digits,
            ),
          }
        : {}),
    },
  };
}

/**
 * Read the held rows, look their `tmn.` tags up in `usermycashbacks.buyerId`
 * and in the users' link lists (`chunk` tags at a time), and build the report.
 */
export async function runLegacyQuarantineCensus(db: CensusDb, chunk = 1000) {
  const read = (
    name: string,
    filter: Record<string, unknown>,
    projection: Record<string, 0 | 1>,
  ) => db.collection(name).find(filter, projection).toArray();
  const rows = await read('conversions', HELD_FILTER, HELD_PROJECTION);
  const tags = distinctTmnTags(rows);
  const found = new Set<string>();
  const linked = new Set<string>();
  for (let start = 0; start < tags.length; start += chunk) {
    const buyerId = { $in: tags.slice(start, start + chunk) };
    const accounts = await read('usermycashbacks', { buyerId }, { buyerId: 1 });
    // The account _id stays in memory: it only keys the users' link lists.
    const tagById = new Map(
      accounts.map((a) => [String(a._id), String(a.buyerId)]),
    );
    tagById.forEach((tag) => found.add(tag));
    if (accounts.length === 0) continue;
    const users = await read(
      'users',
      {
        'mycashback_linked_ids.0': { $exists: true },
        mycashback_linked_ids: { $in: accounts.map((a) => a._id) },
      },
      { _id: 0, mycashback_linked_ids: 1 },
    );
    for (const user of users) {
      for (const id of [user.mycashback_linked_ids ?? []].flat()) {
        const tag = tagById.get(String(id));
        if (tag !== undefined) linked.add(tag);
      }
    }
  }
  return { filter: HELD_FILTER, ...buildCensusReport(rows, { found, linked }) };
}
