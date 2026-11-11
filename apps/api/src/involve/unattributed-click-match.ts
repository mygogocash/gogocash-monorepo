import mongoose, { Types } from 'mongoose';

import { isReleasableOriginalConversionStatus } from 'src/common/conversion-status';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';

import {
  applyPostbackIntegrityQuarantine,
  QUARANTINE_STATUS,
  UNATTRIBUTED_LINK_REASON,
} from './postback-attribution';
import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';

/**
 * #3095 step 2b (owner, 20 Oct 2026), for the #3108 Unclaimed list: match a
 * held untagged Involve order to the member who clicked out to the same
 * programme at the same moment.
 *
 * The `unattributed_manual_link` orders came through a shop's ready-made link
 * stored on the brand, which dropped the member tag. Involve's conversion
 * report still has each order's click time. Our Xtra click records
 * (`deeplinks` with `source: involve_xtra_click`, written by
 * POST /involve/xtra-click since 25 Jul) hold the member, the programme
 * (`offer_id`) and every click time (`click_date`), but not the shop: a row
 * keeps the first shop's link, and a tap on any shop of the programme adds a
 * click time to it. A match therefore means the same programme.
 *
 * The report's clock is checked before any member id is printed: the orders
 * in the same report that carry the partner's member tag show how far its
 * click times sit from our click records (calibrateClock).
 *
 * One member within the window is a match. None is no match, and two or more
 * is never decided here: the order stays on the Unclaimed list, and the member
 * can still file a missing-order claim. This module only reads and proposes.
 * A person checks the member's own Xtra click in PostHog, then an approver
 * attaches the match through the reviewed claim-attach, which checks the order
 * again.
 */

/** "Within a minute or two" (owner rule): two minutes either side. */
export const CLICK_MATCH_WINDOW_MS = 120_000;

/** Other members' clicks this close to a match are counted next to it. */
export const NEARBY_CLICK_WINDOW_MS = 15 * 60_000;

/** A tagged order agrees with our clock when its gap is at most this. */
const CALIBRATION_TOLERANCE_MS = 10_000;

/**
 * Different members whose tagged orders must agree before any member id is
 * printed.
 */
export const CALIBRATION_MIN_MEMBERS = 5;

/** Whole hours either way the partner's click times may be shifted. */
const HOUR_SHIFT_LIMIT = 14;

/** Zero first, then each whole-hour shift either way, nearest first. */
const SHIFT_HOURS: number[] = [0];
for (let hours = 1; hours <= HOUR_SHIFT_LIMIT; hours += 1) {
  SHIFT_HOURS.push(hours, -hours);
}

/** How far either side of a tagged order's click time we look. */
const CALIBRATION_SEARCH_MS = 24 * 60 * 60_000;

/** Rows one programme's Xtra read may return; more refuses the programme. */
export const XTRA_CLICK_READ_LIMIT = 2000;

/**
 * Rows one member read may return. A cut-off read can only miss a click, which
 * makes a gap larger and the report less likely to calibrate.
 */
const MEMBER_CLICK_READ_LIMIT = 50;

export const CALIBRATION_RULE = `Member ids are printed only when at least ${CALIBRATION_MIN_MEMBERS} tagged orders from different members are within ${CALIBRATION_TOLERANCE_MS / 1000} seconds of our click record, the median gap is within ${CALIBRATION_TOLERANCE_MS / 1000} seconds either side, and no whole-hour shift (up to ${HOUR_SHIFT_LIMIT} hours) of the partner's click times agrees with as many members.`;

/** Sources an Involve click is recorded under: a mint, a legacy row, Xtra. */
const INVOLVE_CLICK_SOURCES: unknown[] = ['involve', XTRA_CLICK_SOURCE, null];

export type ClickReportRow = {
  conversion_id: string;
  click_at: Date;
  partner_device?: string;
  partner_referrer?: string;
  partner_source?: string;
};

export type ClickReportRefusal = {
  line: number;
  reason:
    | 'bad_cell_count'
    | 'bad_conversion_id'
    | 'bad_click_time'
    | 'duplicate_conversion_id';
};

export type ClickReport = {
  rows: ClickReportRow[];
  refused: ClickReportRefusal[];
};

/** Stored as a number, so at most 15 digits stay exact. */
const CONVERSION_ID = /^\d{1,15}$/;

/** ISO 8601 to the second, with an explicit offset: Z or +hh:mm. */
const CLICK_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|([+-])(\d{2}):(\d{2}))$/;

const MISSING_COLUMNS =
  'The report needs conversion_id and click_time columns.';

/** Optional report columns, echoed on each result and never used to decide. */
const PARTNER_COLUMNS = [
  ['device', 'partner_device'],
  ['referrer', 'partner_referrer'],
  ['source', 'partner_source'],
] as const;

/**
 * The offset of a click time in minutes east of UTC (Z is zero), or null when
 * the text carries no explicit offset.
 */
function offsetMinutesOf(text: string): number | null {
  const match = CLICK_TIME.exec(text);
  if (!match) return null;
  if (match[2] === 'Z') return 0;
  return (
    (match[3] === '-' ? -1 : 1) * (Number(match[4]) * 60 + Number(match[5]))
  );
}

/** An offset in minutes east of UTC, written as +hh:mm. */
function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const size = Math.abs(minutes);
  const hours = String(Math.floor(size / 60)).padStart(2, '0');
  const rest = String(size % 60).padStart(2, '0');
  return `${sign}${hours}:${rest}`;
}

/**
 * The click time as written, or null. The offset must be explicit, and the
 * time must read back as written: V8 moves 30 February to 2 March and 24:00
 * to the next day, so those are refused rather than moved.
 */
function parseClickTime(text: string): Date | null {
  const offsetMinutes = offsetMinutesOf(text);
  if (offsetMinutes === null) return null;
  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime())) return null;
  const asWritten = new Date(parsed.getTime() + offsetMinutes * 60_000)
    .toISOString()
    .slice(0, 19);
  return asWritten === text.slice(0, 19) ? parsed : null;
}

/**
 * Reads the report a person makes from Involve's conversion report: a header
 * line with `conversion_id` and `click_time` columns (any order, any case),
 * optional `device`, `referrer` and `source` columns, then one order per line
 * with as many cells as the header. Put the report's tagged orders in the
 * same file: they check its clock (calibrateClock). A click time without an
 * offset is refused here; an offset that is present but wrong is not, and the
 * clock check catches it. Every click time in the file must carry the same
 * offset, so a file that mixes two is refused whole, and the error names the
 * offsets found.
 */
export function parseClickReport(csv: string): ClickReport {
  const lines = csv.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.trim() !== '');
  if (headerIndex < 0) throw new Error(MISSING_COLUMNS);
  const header = lines[headerIndex]
    .split(',')
    .map((cell) => cell.trim().toLowerCase());
  const idColumn = header.indexOf('conversion_id');
  const timeColumn = header.indexOf('click_time');
  if (idColumn < 0 || timeColumn < 0) throw new Error(MISSING_COLUMNS);

  const rows: ClickReportRow[] = [];
  const refused: ClickReportRefusal[] = [];
  const seen = new Set<string>();
  const offsets = new Set<number>();
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '') continue;
    const cells = lines[index].split(',').map((cell) => cell.trim());
    const line = index + 1;
    if (cells.length !== header.length) {
      refused.push({ line, reason: 'bad_cell_count' });
      continue;
    }
    const offset = offsetMinutesOf(cells[timeColumn]);
    if (offset !== null) offsets.add(offset);
    const conversionId = cells[idColumn];
    if (!CONVERSION_ID.test(conversionId)) {
      refused.push({ line, reason: 'bad_conversion_id' });
      continue;
    }
    const clickAt = parseClickTime(cells[timeColumn]);
    if (clickAt === null) {
      refused.push({ line, reason: 'bad_click_time' });
      continue;
    }
    if (seen.has(conversionId)) {
      refused.push({ line, reason: 'duplicate_conversion_id' });
      continue;
    }
    seen.add(conversionId);
    const row: ClickReportRow = {
      conversion_id: conversionId,
      click_at: clickAt,
    };
    for (const [column, field] of PARTNER_COLUMNS) {
      const position = header.indexOf(column);
      if (position >= 0 && cells[position] !== '') {
        row[field] = cells[position];
      }
    }
    rows.push(row);
  }
  if (offsets.size > 1) {
    const found = [...offsets]
      .sort((left, right) => left - right)
      .map(formatOffset)
      .join(', ');
    throw new Error(
      `The click times carry more than one UTC offset (${found}). One report must come from one Involve export, with the same offset on every click time.`,
    );
  }
  return { rows, refused };
}

export type OrderEligibility =
  | { eligible: true; offer_id: number; partner_status: string }
  | {
      eligible: false;
      reason:
        | 'not_found'
        | 'ambiguous_conversion_id'
        | 'not_involve'
        | 'not_held_untagged'
        | 'already_has_member'
        | 'already_paid'
        | 'fx_pending'
        | 'other_hold_recorded'
        | 'partner_status_not_payable'
        | 'integrity_hold'
        | 'no_offer';
      partner_status?: string;
    };

/** As PAID_OUT_MARKERS in conversion-ingest.service.ts (not exported there). */
const PAID_OUT_MARKERS = [
  'legacy_point_payout_key',
  'legacy_point_reconciled_at',
  'quest_payout_key',
  'referral_bonus_payout_key',
] as const;

function nonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** The member a stored row names, as storedUserIdOf in claim-attach does. */
function storedMemberOf(row: Record<string, unknown>): string | null {
  const direct =
    row.user_id === undefined || row.user_id === null
      ? ''
      : String(row.user_id).trim();
  if (direct) return direct;
  return parseUserIdFromAffSub1(
    typeof row.aff_sub1 === 'string' ? row.aff_sub1 : undefined,
  );
}

function rawOf(row: Record<string, unknown>): Record<string, unknown> {
  return row.raw && typeof row.raw === 'object' && !Array.isArray(row.raw)
    ? (row.raw as Record<string, unknown>)
    : {};
}

function isInvolveRow(row: Record<string, unknown>): boolean {
  return (
    row.source === undefined || row.source === null || row.source === 'involve'
  );
}

/**
 * Whether a held order can be matched at all. These are the claim-attach's
 * row-level fences, in its order (evaluateClaimAttach in
 * conversion-ingest.service.ts), plus a usable programme id. The attach alone
 * checks what needs more reads: the member (found, not disabled, no deletion
 * pending) and an order already compensated (#3114), so a match can still be
 * refused there. `rows` is every stored conversion with the report's id.
 */
export function unattributedOrderEligibility(
  rows: Record<string, unknown>[],
): OrderEligibility {
  if (rows.length === 0) return { eligible: false, reason: 'not_found' };
  if (rows.length > 1) {
    return { eligible: false, reason: 'ambiguous_conversion_id' };
  }
  const row = rows[0];
  if (!isInvolveRow(row)) return { eligible: false, reason: 'not_involve' };
  if (
    row.conversion_status !== QUARANTINE_STATUS ||
    row.flag_reason !== UNATTRIBUTED_LINK_REASON
  ) {
    return { eligible: false, reason: 'not_held_untagged' };
  }
  const hasMember =
    storedMemberOf(row) !== null || nonEmptyString(row.attribution_source);
  if (hasMember) return { eligible: false, reason: 'already_has_member' };
  if (
    row.add_point === true ||
    PAID_OUT_MARKERS.some(
      (field) =>
        row[field] !== undefined && row[field] !== null && row[field] !== '',
    )
  ) {
    return { eligible: false, reason: 'already_paid' };
  }
  if (row.ingest_fx_pending === true) {
    return { eligible: false, reason: 'fx_pending' };
  }
  const raw = rawOf(row);
  if (raw.original_flag_reason !== undefined) {
    return { eligible: false, reason: 'other_hold_recorded' };
  }
  const partnerStatus =
    typeof raw.original_conversion_status === 'string'
      ? raw.original_conversion_status
      : '';
  if (!isReleasableOriginalConversionStatus(partnerStatus)) {
    return {
      eligible: false,
      reason: 'partner_status_not_payable',
      ...(partnerStatus ? { partner_status: partnerStatus } : {}),
    };
  }
  const restored = applyPostbackIntegrityQuarantine({
    ...row,
    conversion_status: partnerStatus,
    flag_reason: undefined,
  });
  if (restored.conversion_status === QUARANTINE_STATUS) {
    return {
      eligible: false,
      reason: 'integrity_hold',
      partner_status: partnerStatus,
    };
  }
  const offer = Number(row.offer_id);
  if (!Number.isSafeInteger(offer) || offer <= 0) {
    return {
      eligible: false,
      reason: 'no_offer',
      partner_status: partnerStatus,
    };
  }
  return { eligible: true, offer_id: offer, partner_status: partnerStatus };
}

/** A `deeplinks` row as the click reads project it. */
export type ClickRecord = {
  user_id?: unknown;
  offer_id?: unknown;
  source?: unknown;
  click_date?: unknown;
};

/** A report order whose member the partner's tag names (calibrationOrderOf). */
export type TaggedOrder = { user_id: string; offer_id: number };

function memberOf(value: unknown): string | null {
  const member =
    value === undefined || value === null
      ? ''
      : String(value).trim().toLowerCase();
  return /^[a-f0-9]{24}$/.test(member) ? member : null;
}

function clickTimesOf(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => new Date(item as string | number | Date).getTime())
    .filter((time) => Number.isFinite(time));
}

function timeOf(value: Date): number {
  return value instanceof Date ? value.getTime() : Number.NaN;
}

function isXtraClickOn(click: ClickRecord, offerId: number): boolean {
  return (
    click.source === XTRA_CLICK_SOURCE && Number(click.offer_id) === offerId
  );
}

export type ClickMatch =
  | {
      outcome: 'matched';
      user_id: string;
      seconds_apart: number;
      signed_seconds: number;
      other_members_within_15m: number;
      other_clicks_within_15m: number;
    }
  | { outcome: 'no_click' }
  | { outcome: 'ambiguous'; members: number }
  | { outcome: 'refused'; reason: 'bad_click_time' };

/**
 * The members whose Xtra click on this programme falls within the window
 * around the partner's click time. Every `click_date` entry counts, and a
 * member on several rows counts once, at the closest click (the earlier one on
 * a tie). `signed_seconds` is our click record minus the partner's time. A
 * match also counts the other members of the programme, and their clicks,
 * within 15 minutes either side, without naming them. A time that is not a
 * real date matches nothing.
 */
export function matchClick(
  clickAt: Date,
  offerId: number,
  clicks: ClickRecord[],
): ClickMatch {
  const target = timeOf(clickAt);
  if (!Number.isFinite(target)) {
    return { outcome: 'refused', reason: 'bad_click_time' };
  }
  const closest = new Map<string, { distance: number; signed: number }>();
  const nearby = new Map<string, number>();
  for (const click of clicks) {
    if (!isXtraClickOn(click, offerId)) continue;
    const member = memberOf(click.user_id);
    if (member === null) continue;
    for (const time of clickTimesOf(click.click_date)) {
      const signed = time - target;
      const distance = Math.abs(signed);
      if (distance <= NEARBY_CLICK_WINDOW_MS) {
        nearby.set(member, (nearby.get(member) ?? 0) + 1);
      }
      if (!(distance <= CLICK_MATCH_WINDOW_MS)) continue;
      const best = closest.get(member);
      if (
        best === undefined ||
        distance < best.distance ||
        (distance === best.distance && signed < best.signed)
      ) {
        closest.set(member, { distance, signed });
      }
    }
  }
  if (closest.size === 0) return { outcome: 'no_click' };
  if (closest.size > 1) return { outcome: 'ambiguous', members: closest.size };
  const [[userId, best]] = [...closest.entries()];
  let otherMembers = 0;
  let otherClicks = 0;
  for (const [member, count] of nearby) {
    if (member === userId) continue;
    otherMembers += 1;
    otherClicks += count;
  }
  return {
    outcome: 'matched',
    user_id: userId,
    seconds_apart: Math.round(best.distance / 1000),
    signed_seconds: Math.round(best.signed / 1000),
    other_members_within_15m: otherMembers,
    other_clicks_within_15m: otherClicks,
  };
}

/**
 * A report order whose member the partner's own tag names, for the clock
 * check: one Involve row that is not held, was not attached by a claim, and
 * names a member and a programme. Held rows are left out: their tag may be
 * one we never issued.
 */
export function calibrationOrderOf(
  rows: Record<string, unknown>[],
): TaggedOrder | null {
  if (rows.length !== 1) return null;
  const row = rows[0];
  if (
    !isInvolveRow(row) ||
    row.conversion_status === QUARANTINE_STATUS ||
    nonEmptyString(row.attribution_source)
  ) {
    return null;
  }
  const member = memberOf(storedMemberOf(row));
  const offer = Number(row.offer_id);
  if (member === null || !Number.isSafeInteger(offer) || offer <= 0) {
    return null;
  }
  return { user_id: member, offer_id: offer };
}

function isMemberClickOn(click: ClickRecord, order: TaggedOrder): boolean {
  return (
    INVOLVE_CLICK_SOURCES.includes(click.source ?? null) &&
    Number(click.offer_id) === order.offer_id &&
    memberOf(click.user_id) === order.user_id
  );
}

/**
 * The signed gap in ms from the partner's click time to the nearest click
 * record of this member on this programme (our record minus the partner's
 * time; the earlier one on a tie), or null when none is within a day.
 */
export function nearestClickGap(
  clickAt: Date,
  order: TaggedOrder,
  clicks: ClickRecord[],
): number | null {
  const target = timeOf(clickAt);
  if (!Number.isFinite(target)) return null;
  let nearest: number | null = null;
  for (const click of clicks) {
    if (!isMemberClickOn(click, order)) continue;
    for (const time of clickTimesOf(click.click_date)) {
      const gap = time - target;
      if (Math.abs(gap) > CALIBRATION_SEARCH_MS) continue;
      if (
        nearest === null ||
        Math.abs(gap) < Math.abs(nearest) ||
        (Math.abs(gap) === Math.abs(nearest) && gap < nearest)
      ) {
        nearest = gap;
      }
    }
  }
  return nearest;
}

/** Why the clock check refused a report, in the order the checks run. */
type ClockRefusal =
  'members_below_minimum' | 'median_gap_too_large' | 'hour_shift_ambiguous';

export type ClockCalibration = {
  tagged_orders: number;
  with_click_record: number;
  within_10_seconds: number;
  members_within_10_seconds: number;
  median_gap_seconds: number | null;
  p10_gap_seconds: number | null;
  p90_gap_seconds: number | null;
} & (
  | { calibrated: true }
  | { calibrated: false; reason: ClockRefusal; detail: string }
);

/**
 * One tagged order's clock reading: its member, and the signed gap in ms from
 * the partner's click time to the member's nearest click record, for each
 * whole-hour shift of that time in SHIFT_HOURS. The gap is null when the member
 * has no click record within a day.
 */
export type ClockReading = {
  user_id: string;
  gaps_ms: ReadonlyMap<number, number | null>;
};

/** Milliseconds as seconds with one decimal. */
function seconds(ms: number): number {
  return Math.round(ms / 100) / 10;
}

/** A count with its noun, in the plural unless the count is one. */
function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

/**
 * The tagged orders whose gap at this shift is within the tolerance, and how
 * many distinct members they belong to.
 */
function agreementAt(
  readings: ClockReading[],
  hours: number,
): { orders: number; members: number } {
  const members = new Set<string>();
  let orders = 0;
  for (const reading of readings) {
    const gap = reading.gaps_ms.get(hours) ?? null;
    if (gap === null || Math.abs(gap) > CALIBRATION_TOLERANCE_MS) continue;
    orders += 1;
    members.add(reading.user_id);
  }
  return { orders, members: members.size };
}

/**
 * The clock reading of one tagged order. The member's nearest click record is
 * found again for the partner's click time moved by each whole-hour shift. The
 * member read covers a day either side of the click, which holds every click
 * within the tolerance of a shift of up to HOUR_SHIFT_LIMIT hours.
 */
export function clockReadingOf(
  clickAt: Date,
  order: TaggedOrder,
  clicks: ClickRecord[],
): ClockReading {
  const gaps = new Map<number, number | null>();
  for (const hours of SHIFT_HOURS) {
    const shifted = new Date(clickAt.getTime() + hours * 3_600_000);
    gaps.set(hours, nearestClickGap(shifted, order, clicks));
  }
  return { user_id: order.user_id, gaps_ms: gaps };
}

/**
 * The clock check (#3108 review). An offset that is present but wrong moves
 * every click window, and a lone member in the wrong window looks exactly like
 * a match. Each tagged order's gap to its own member's click record shows the
 * offset. Member ids are printed only when the report passes three checks, in
 * this order: at least CALIBRATION_MIN_MEMBERS different members have a gap
 * within the tolerance; the median gap is within it either side; and no
 * whole-hour shift of the partner's click times agrees with as many members.
 * The last check catches a member who taps all the time, whose clicks agree
 * with every shift alike. `taggedOrders` counts the tagged orders read, and
 * `readings` holds one reading per tagged order that names a member and a
 * programme.
 */
export function calibrateClock(
  taggedOrders: number,
  readings: ClockReading[],
): ClockCalibration {
  const sorted = readings
    .map((reading) => reading.gaps_ms.get(0) ?? null)
    .filter((gap): gap is number => gap !== null && Number.isFinite(gap))
    .sort((left, right) => left - right);
  const count = sorted.length;
  const own = agreementAt(readings, 0);
  const median =
    count === 0
      ? null
      : count % 2 === 1
        ? sorted[(count - 1) / 2]
        : (sorted[count / 2 - 1] + sorted[count / 2]) / 2;
  const numbers = {
    tagged_orders: taggedOrders,
    with_click_record: count,
    within_10_seconds: own.orders,
    members_within_10_seconds: own.members,
    median_gap_seconds: median === null ? null : seconds(median),
    p10_gap_seconds:
      count === 0 ? null : seconds(sorted[Math.ceil(count / 10) - 1]),
    p90_gap_seconds:
      count === 0 ? null : seconds(sorted[Math.ceil((count * 9) / 10) - 1]),
  };
  const medianText = median === null ? 'none' : `${seconds(median)} seconds`;
  const observed = `This report has ${plural(own.members, 'member')} within ${CALIBRATION_TOLERANCE_MS / 1000} seconds (${own.orders} of ${plural(taggedOrders, 'tagged order')}) and a median gap of ${medianText}.`;
  const advice =
    'Check the click time offset, or add the tagged orders of the same report window.';
  if (own.members < CALIBRATION_MIN_MEMBERS) {
    return {
      ...numbers,
      calibrated: false,
      reason: 'members_below_minimum',
      detail: `${CALIBRATION_RULE} ${observed} ${advice}`,
    };
  }
  if (median === null || Math.abs(median) > CALIBRATION_TOLERANCE_MS) {
    return {
      ...numbers,
      calibrated: false,
      reason: 'median_gap_too_large',
      detail: `${CALIBRATION_RULE} ${observed} ${advice}`,
    };
  }
  let strongest = { hours: 0, members: -1 };
  for (const hours of SHIFT_HOURS) {
    if (hours === 0) continue;
    const members = agreementAt(readings, hours).members;
    if (members > strongest.members) strongest = { hours, members };
  }
  if (strongest.members >= own.members) {
    const signed =
      strongest.hours > 0 ? `+${strongest.hours}` : `${strongest.hours}`;
    return {
      ...numbers,
      calibrated: false,
      reason: 'hour_shift_ambiguous',
      detail: `${CALIBRATION_RULE} A ${signed} hour shift of the partner's click times agrees with ${plural(strongest.members, 'member')}, as many as the report's own times (${plural(own.members, 'member')}), so the offset cannot be told apart from that shift. ${advice}`,
    };
  }
  return { ...numbers, calibrated: true };
}

export type ReadQuery = {
  filter: Record<string, unknown>;
  projection: Record<string, 1 | 0>;
  limit: number;
};

/** The fences above, the programme and the order refs. Never a name, email or phone. */
const ORDER_PROJECTION: Record<string, 1> = {
  source: 1,
  conversion_status: 1,
  flag_reason: 1,
  user_id: 1,
  aff_sub1: 1,
  attribution_source: 1,
  offer_id: 1,
  offer_name: 1,
  payout: 1,
  sale_amount: 1,
  add_point: 1,
  ingest_fx_pending: 1,
  legacy_point_payout_key: 1,
  legacy_point_reconciled_at: 1,
  quest_payout_key: 1,
  referral_bonus_payout_key: 1,
  'raw.original_conversion_status': 1,
  'raw.original_flag_reason': 1,
  adv_sub1: 1,
  adv_sub2: 1,
  adv_sub3: 1,
  adv_sub4: 1,
  adv_sub5: 1,
};

/** Never the tracking link. */
const CLICK_PROJECTION: Record<string, 1 | 0> = {
  _id: 0,
  user_id: 1,
  offer_id: 1,
  source: 1,
  click_date: 1,
};

/**
 * The order read: a point read on the `conversion_id_1` index, which is not
 * unique. The read is limited to two rows, so a conversion id stored twice is
 * seen and refused.
 */
export function orderQuery(conversionId: string): ReadQuery {
  return {
    filter: { conversion_id: Number(conversionId) },
    projection: { ...ORDER_PROJECTION },
    limit: 2,
  };
}

/**
 * The Xtra click read for one programme (the owner's rule names our Xtra click
 * records). Both fences are required: `offer_id` is not unique across
 * networks, and minted rows are not Xtra clicks. The range reaches
 * NEARBY_CLICK_WINDOW_MS past the earliest and the latest order, so a second
 * member just before the first order and the nearby count are both read. One
 * row more than XTRA_CLICK_READ_LIMIT is asked for, so a cut-off read is seen
 * and refused rather than matched.
 */
export function xtraClickQuery(offerId: number, clickTimes: Date[]): ReadQuery {
  const times = clickTimes.map((time) => time.getTime());
  return {
    filter: {
      source: XTRA_CLICK_SOURCE,
      offer_id: offerId,
      click_date: mongoose.trusted({
        $elemMatch: {
          $gte: new Date(Math.min(...times) - NEARBY_CLICK_WINDOW_MS),
          $lte: new Date(Math.max(...times) + NEARBY_CLICK_WINDOW_MS),
        },
      }),
    },
    projection: { ...CLICK_PROJECTION },
    limit: XTRA_CLICK_READ_LIMIT + 1,
  };
}

/**
 * The clock-check read for one tagged order: its member's click records on
 * its programme under any Involve source, a day either side. Served by the
 * `deeplink_owner_offer_merchant_v1` index (user_id, offer_id prefix).
 */
export function memberClickQuery(order: TaggedOrder, clickAt: Date): ReadQuery {
  return {
    filter: {
      user_id: new Types.ObjectId(order.user_id),
      offer_id: order.offer_id,
      source: mongoose.trusted({ $in: [...INVOLVE_CLICK_SOURCES] }),
      click_date: mongoose.trusted({
        $elemMatch: {
          $gte: new Date(clickAt.getTime() - CALIBRATION_SEARCH_MS),
          $lte: new Date(clickAt.getTime() + CALIBRATION_SEARCH_MS),
        },
      }),
    },
    projection: { ...CLICK_PROJECTION },
    limit: MEMBER_CLICK_READ_LIMIT,
  };
}
