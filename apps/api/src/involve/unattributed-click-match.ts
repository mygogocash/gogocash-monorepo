import { isReleasableOriginalConversionStatus } from 'src/common/conversion-status';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';

import {
  QUARANTINE_STATUS,
  UNATTRIBUTED_LINK_REASON,
} from './postback-attribution';

/**
 * #3095 step 2b (owner, 20 Oct 2026), for the #3108 Unclaimed list: match a
 * held untagged Involve order to the member who clicked out to the same shop
 * at the same moment.
 *
 * The `unattributed_manual_link` orders came through a shop's ready-made link
 * stored on the brand, which dropped the member tag. Involve's conversion
 * report still has each order's click time. Our Xtra click records
 * (`deeplinks` with `source: involve_xtra_click`, written by
 * POST /involve/xtra-click since 25 Jul) hold the member, the shop and every
 * click time (`click_date`).
 *
 * One member within the window is a match. None is no match, and two or more
 * is never decided here: the order stays on the Unclaimed list, and the member
 * can still file a missing-order claim. This module only reads and proposes.
 * An approver attaches a match through the reviewed claim-attach, which checks
 * the order again.
 */

/** "Within a minute or two" (owner rule): two minutes either side. */
export const CLICK_MATCH_WINDOW_MS = 120_000;

export type ClickReportRow = { conversion_id: string; click_at: Date };

export type ClickReportRefusal = {
  line: number;
  reason: 'bad_conversion_id' | 'bad_click_time' | 'duplicate_conversion_id';
};

/** Stored as a number, so at most 15 digits stay exact. */
const CONVERSION_ID = /^\d{1,15}$/;

/** ISO 8601 to the second, with an explicit offset: Z or +hh:mm. */
const CLICK_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

const MISSING_COLUMNS =
  'The report needs conversion_id and click_time columns.';

/**
 * Reads the report a person makes from Involve's conversion report: a header
 * line with `conversion_id` and `click_time` columns (any order, any case,
 * other columns ignored), then one order per line. A click time without an
 * offset is refused, so a time zone mix-up cannot shift every click.
 */
export function parseClickReport(csv: string): {
  rows: ClickReportRow[];
  refused: ClickReportRefusal[];
} {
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
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    if (lines[index].trim() === '') continue;
    const cells = lines[index].split(',').map((cell) => cell.trim());
    const line = index + 1;
    const conversionId = cells[idColumn] ?? '';
    const clickTime = cells[timeColumn] ?? '';
    if (!CONVERSION_ID.test(conversionId)) {
      refused.push({ line, reason: 'bad_conversion_id' });
      continue;
    }
    const clickAt = new Date(clickTime);
    if (!CLICK_TIME.test(clickTime) || !Number.isFinite(clickAt.getTime())) {
      refused.push({ line, reason: 'bad_click_time' });
      continue;
    }
    if (seen.has(conversionId)) {
      refused.push({ line, reason: 'duplicate_conversion_id' });
      continue;
    }
    seen.add(conversionId);
    rows.push({ conversion_id: conversionId, click_at: clickAt });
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
        | 'partner_status_not_payable'
        | 'no_offer';
      partner_status?: string;
    };

/**
 * Whether a held order can be matched at all: the first fences the
 * claim-attach applies, so the match never proposes what the attach refuses.
 * `rows` is every stored conversion with the report's conversion id.
 */
export function unattributedOrderEligibility(
  rows: Record<string, unknown>[],
): OrderEligibility {
  if (rows.length === 0) return { eligible: false, reason: 'not_found' };
  if (rows.length > 1) {
    return { eligible: false, reason: 'ambiguous_conversion_id' };
  }
  const row = rows[0];
  if (
    row.source !== undefined &&
    row.source !== null &&
    row.source !== 'involve'
  ) {
    return { eligible: false, reason: 'not_involve' };
  }
  if (
    row.conversion_status !== QUARANTINE_STATUS ||
    row.flag_reason !== UNATTRIBUTED_LINK_REASON
  ) {
    return { eligible: false, reason: 'not_held_untagged' };
  }
  const member =
    (row.user_id !== undefined &&
      row.user_id !== null &&
      String(row.user_id).trim() !== '') ||
    parseUserIdFromAffSub1(
      typeof row.aff_sub1 === 'string' ? row.aff_sub1 : undefined,
    ) !== null ||
    (typeof row.attribution_source === 'string' &&
      row.attribution_source.trim() !== '');
  if (member) return { eligible: false, reason: 'already_has_member' };
  const raw =
    row.raw && typeof row.raw === 'object' && !Array.isArray(row.raw)
      ? (row.raw as Record<string, unknown>)
      : {};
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
  const offerId = Number(row.offer_id);
  if (!Number.isSafeInteger(offerId) || offerId <= 0) {
    return {
      eligible: false,
      reason: 'no_offer',
      partner_status: partnerStatus,
    };
  }
  return { eligible: true, offer_id: offerId, partner_status: partnerStatus };
}

export type ClickMatch =
  | { outcome: 'matched'; user_id: string; seconds_apart: number }
  | { outcome: 'no_click' }
  | { outcome: 'ambiguous'; members: number };

/**
 * The members whose Xtra click on this shop falls within the window around the
 * partner's click time. `clicks` are `deeplinks` rows for the order's offer;
 * every `click_date` entry counts, and a member on several rows counts once.
 */
export function matchClick(
  clickAt: Date,
  clicks: { user_id?: unknown; click_date?: unknown }[],
  windowMs: number = CLICK_MATCH_WINDOW_MS,
): ClickMatch {
  const target = clickAt.getTime();
  const closest = new Map<string, number>();
  for (const click of clicks) {
    const member =
      click.user_id === undefined || click.user_id === null
        ? ''
        : String(click.user_id).trim().toLowerCase();
    if (!/^[a-f0-9]{24}$/.test(member)) continue;
    const dates = Array.isArray(click.click_date) ? click.click_date : [];
    for (const value of dates) {
      const time = new Date(value as string | number | Date).getTime();
      if (!Number.isFinite(time)) continue;
      const distance = Math.abs(time - target);
      if (distance > windowMs) continue;
      const best = closest.get(member);
      if (best === undefined || distance < best) closest.set(member, distance);
    }
  }
  if (closest.size === 0) return { outcome: 'no_click' };
  if (closest.size > 1) return { outcome: 'ambiguous', members: closest.size };
  const [[userId, distance]] = [...closest.entries()];
  return {
    outcome: 'matched',
    user_id: userId,
    seconds_apart: Math.round(distance / 1000),
  };
}
