/**
 * Monthly archive of orders, taps and missing-order claims (#3110).
 *
 * Owner decision (2 Oct 2026): orders are never deleted, and a monthly
 * archive file is kept in our own storage for 2 years, with the member id
 * only: no names, emails, phone numbers or addresses. Every field written is
 * on the allowlist below, so a new field on a collection cannot slip into the
 * file. Pure helpers; `scripts/archive-partner-reread-month.ts` does the I/O.
 */

import mongoose from 'mongoose';
import { createHash } from 'node:crypto';

import {
  involveCohortRange,
  isInvolveCohort,
} from './involve-reconciliation-cohorts';

/** Rows read per collection per month; more than this fails the archive. */
export const PARTNER_REREAD_ARCHIVE_ROW_LIMIT = 50_000;

const ARCHIVE_ROW_KINDS = ['conversion', 'tracking_tap', 'claim'] as const;
type ArchiveRowKind = (typeof ARCHIVE_ROW_KINDS)[number];

/** Every field an archive row may carry, and nothing else. */
export const ARCHIVE_ROW_KEYS = [
  'kind',
  'month',
  'record_id',
  'member_id',
  'status',
  'partner',
  'occurred_at',
  'conversion_id',
  'offer_id',
  'currency',
  'sale_amount',
  'payout',
] as const;

export type PartnerRereadArchiveRow = {
  kind: ArchiveRowKind;
  month: string;
  record_id: string;
  member_id: string | null;
  status: string | null;
  partner: string | null;
  occurred_at: string | null;
  /** Orders only: the partner's order id, the shop and the money facts. */
  conversion_id?: number | null;
  offer_id?: number | null;
  currency?: string | null;
  sale_amount?: number | null;
  payout?: number | null;
};

type Doc = Record<string, unknown>;

/** The fields the script projects from each collection, matching the rows. */
export const ARCHIVE_PROJECTIONS = {
  conversions: {
    _id: 1,
    user_id: 1,
    conversion_id: 1,
    offer_id: 1,
    conversion_status: 1,
    source: 1,
    datetime_conversion: 1,
    currency: 1,
    sale_amount: 1,
    payout: 1,
  },
  tracking_taps: {
    _id: 1,
    user_id: 1,
    partner: 1,
    result: 1,
    occurred_at: 1,
  },
  missionorders: {
    _id: 1,
    user_id: 1,
    status: 1,
    purchase_date: 1,
    purchaseDate: 1,
  },
} as const;

/** A month as instants (for Date fields) and as days (for text dates). */
export function archiveMonthBounds(month: string): {
  start: Date;
  endExclusive: Date;
  startDate: string;
  endDate: string;
} {
  const { start_date, end_date } = involveCohortRange(month);
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  return {
    start: new Date(`${start_date}T00:00:00.000Z`),
    // Date.UTC takes a 0-based month, so the 1-based number is next month.
    endExclusive: new Date(Date.UTC(year, monthNumber, 1)),
    startDate: start_date,
    endDate: end_date,
  };
}

function idString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && 'toString' in value) {
    const text = String(value);
    return text === '[object Object]' ? null : text;
  }
  return null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isoDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

/** Builds the redacted rows for one month, orders first, then taps, claims. */
export function toArchiveRows(
  month: string,
  docs: {
    conversions: readonly Doc[];
    taps: readonly Doc[];
    claims: readonly Doc[];
  },
): PartnerRereadArchiveRow[] {
  return [
    ...docs.conversions.map((doc): PartnerRereadArchiveRow => ({
      kind: 'conversion',
      month,
      record_id: String(doc._id),
      member_id: idString(doc.user_id),
      status: text(doc.conversion_status),
      // Legacy Involve rows carry no source.
      partner: text(doc.source) ?? 'involve',
      occurred_at: isoDate(doc.datetime_conversion),
      conversion_id: finite(doc.conversion_id),
      offer_id: finite(doc.offer_id),
      currency: text(doc.currency),
      sale_amount: finite(doc.sale_amount),
      payout: finite(doc.payout),
    })),
    ...docs.taps.map((doc): PartnerRereadArchiveRow => ({
      kind: 'tracking_tap',
      month,
      record_id: String(doc._id),
      member_id: idString(doc.user_id),
      status: text(doc.result),
      partner: text(doc.partner),
      occurred_at: isoDate(doc.occurred_at),
    })),
    ...docs.claims.map((doc): PartnerRereadArchiveRow => ({
      kind: 'claim',
      month,
      record_id: String(doc._id),
      member_id: idString(doc.user_id),
      status: text(doc.status),
      partner: null,
      occurred_at: isoDate(doc.purchase_date) ?? isoDate(doc.purchaseDate),
    })),
  ];
}

export type ArchiveVerification = {
  ok: boolean;
  counts: Record<ArchiveRowKind, number>;
  /** One line per problem, naming the line and field, never the value. */
  problems: string[];
};

/**
 * The restore check: reads an archive file back and confirms every line is a
 * row of the expected month, of a known kind, with a record id and only
 * allowlisted fields. A problem names the field, never the value found.
 */
export function verifyArchiveText(
  body: string,
  month: string,
): ArchiveVerification {
  const counts: Record<ArchiveRowKind, number> = {
    conversion: 0,
    tracking_tap: 0,
    claim: 0,
  };
  const problems: string[] = [];
  const allowed = new Set<string>(ARCHIVE_ROW_KEYS);
  const kinds = new Set<string>(ARCHIVE_ROW_KINDS);
  body.split('\n').forEach((line, index) => {
    if (line.trim() === '') return;
    const at = `line ${index + 1}`;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      problems.push(`${at}: not valid JSON`);
      return;
    }
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      problems.push(`${at}: not a row`);
      return;
    }
    const record = row as Record<string, unknown>;
    const extra = Object.keys(record).filter((key) => !allowed.has(key));
    if (record.month !== month) {
      // Only a real month label is echoed; anything else is just "month".
      const found =
        typeof record.month === 'string' && isInvolveCohort(record.month)
          ? `month ${record.month}`
          : 'month';
      problems.push(`${at}: ${found} is not ${month}`);
    } else if (typeof record.kind !== 'string' || !kinds.has(record.kind)) {
      problems.push(`${at}: unknown kind`);
    } else if (extra.length > 0) {
      problems.push(`${at}: unexpected field ${extra.join(', ')}`);
    } else if (typeof record.record_id !== 'string' || !record.record_id) {
      problems.push(`${at}: missing record_id`);
    } else {
      counts[record.kind as ArchiveRowKind] += 1;
    }
  });
  return { ok: problems.length === 0, counts, problems };
}

/** Where one month's archive lives in the archive bucket (#3110 slice 2). */
export function partnerArchiveObjectKey(month: string): string {
  archiveMonthBounds(month); // throws INVALID_COHORT for a bad month
  return `partner-reread-archive/${month}.ndjson`;
}

/** The calendar month (UTC) before the one `now` falls in, as `YYYY-MM`. */
export function previousArchiveMonth(now: Date): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth(); // 0-based: the previous month, 1-based
  return month === 0
    ? `${year - 1}-12`
    : `${year}-${String(month).padStart(2, '0')}`;
}

/** One JSON row per line, with a trailing newline when there are rows. */
export function serializeArchiveRows(
  rows: readonly PartnerRereadArchiveRow[],
): string {
  return (
    rows.map((row) => JSON.stringify(row)).join('\n') +
    (rows.length > 0 ? '\n' : '')
  );
}

export function archiveSha256(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

/** The reads the archive needs, as the script and the job both call them. */
export type ArchiveReadDb = {
  collection(name: string): {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): {
      sort(sort: Record<string, 1>): {
        limit(count: number): { toArray(): Promise<Doc[]> };
      };
    };
  };
};

/**
 * Reads one month of orders, taps and claims, at most one row more than the
 * limit per collection, so a month that does not fit is named in `tooMany`
 * instead of being cut off.
 */
export async function readPartnerRereadArchiveMonth(
  db: ArchiveReadDb,
  month: string,
): Promise<{
  rows: PartnerRereadArchiveRow[];
  found: { conversions: number; taps: number; claims: number };
  tooMany: string[];
}> {
  const { start, endExclusive, startDate } = archiveMonthBounds(month);
  // Text purchase dates (`YYYY-MM-DD...`) of this month sort below this.
  const nextMonthDate = endExclusive.toISOString().slice(0, 10);
  const limit = PARTNER_REREAD_ARCHIVE_ROW_LIMIT;
  const read = (
    name: keyof typeof ARCHIVE_PROJECTIONS,
    filter: Record<string, unknown>,
  ) =>
    db
      .collection(name)
      .find(filter, { projection: { ...ARCHIVE_PROJECTIONS[name] } })
      .sort({ _id: 1 })
      .limit(limit + 1)
      .toArray();
  const conversions = await read('conversions', {
    datetime_conversion: mongoose.trusted({ $gte: start, $lt: endExclusive }),
  });
  const taps = await read('tracking_taps', {
    occurred_at: mongoose.trusted({ $gte: start, $lt: endExclusive }),
  });
  const claims = await read('missionorders', {
    $or: [
      { purchase_date: mongoose.trusted({ $gte: start, $lt: endExclusive }) },
      {
        purchase_date: mongoose.trusted({ $in: [null] }),
        purchaseDate: mongoose.trusted({ $gte: startDate, $lt: nextMonthDate }),
      },
    ],
  });
  const tooMany = [
    conversions.length > limit ? 'conversions' : null,
    taps.length > limit ? 'tracking_taps' : null,
    claims.length > limit ? 'missionorders' : null,
  ].filter((name): name is string => name !== null);
  return {
    rows: toArchiveRows(month, { conversions, taps, claims }),
    found: {
      conversions: conversions.length,
      taps: taps.length,
      claims: claims.length,
    },
    tooMany,
  };
}
