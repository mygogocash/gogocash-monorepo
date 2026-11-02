import {
  ADMIN_V2_CONVERSION_EXPORT_COLUMNS,
  type AdminV2ConversionExportColumn,
} from '@gogocash/contracts';

import { canonicalConversionStatus } from 'src/common/conversion-status';
import { csvCell } from 'src/common/csv-cell';
import { cutMoney2 } from 'src/withdraw/cut-money';

/**
 * #4364 (BE-23): the conversion list as a CSV file, behind page 20's
 * "Export (CSV)". The service reads the rows with the list's own filters and
 * country scope; this file only turns them into text.
 */

/** What a mistyped `market` is refused with: the dashboard's words (#3678). */
export const CONVERSION_EXPORT_MARKET_MESSAGE =
  'market must be a two-letter ISO 3166-1 alpha-2 code';

/**
 * The fields the export reads from each conversion, after the list's offer
 * join and payout stages (`payoutNew` is computed there). Nothing else leaves
 * the database: no name, email or phone is ever read.
 */
export const CONVERSION_EXPORT_PROJECTION = {
  _id: 0,
  conversion_id: 1,
  datetime_conversion: 1,
  offer_name: 1,
  offer_id: 1,
  merchant_id: 1,
  market: 1,
  aff_sub1: 1,
  adv_sub1: 1,
  adv_sub2: 1,
  adv_sub3: 1,
  adv_sub4: 1,
  currency: 1,
  sale_amount: 1,
  payout: 1,
  payoutNew: 1,
  conversion_status: 1,
} as const;

/** One conversion as the export reads it (see the projection). */
export type ConversionExportRow = {
  [
    field in Exclude<keyof typeof CONVERSION_EXPORT_PROJECTION, '_id'>
  ]?: unknown;
};

const BYTE_ORDER_MARK = '﻿';
/** The stored `aff_sub1` carries the member as `user_id:<id>` (optimise.mappers.ts). */
const MEMBER_PREFIX = 'user_id:';

/**
 * The file: a UTF-8 byte-order mark (so Thai shop names open correctly in
 * Excel), the contract's header, one line per row in the order given (newest
 * first from the service) and a trailing newline. Every cell goes through
 * `csvCell`, the formula guard the other exports share.
 */
export function renderConversionCsv(
  rows: readonly ConversionExportRow[],
): string {
  return (
    BYTE_ORDER_MARK +
    [ADMIN_V2_CONVERSION_EXPORT_COLUMNS.join(','), ...rows.map(line)].join(
      '\n',
    ) +
    '\n'
  );
}

function line(row: ConversionExportRow): string {
  const cells: Record<AdminV2ConversionExportColumn, string> = {
    conversion_id: text(row.conversion_id),
    converted_at: isoTime(row.datetime_conversion),
    shop: text(row.offer_name),
    offer_id: text(row.offer_id),
    merchant_id: text(row.merchant_id),
    market: text(row.market),
    member_user_id: memberUserId(row.aff_sub1),
    order_id_1: text(row.adv_sub1),
    order_id_2: text(row.adv_sub2),
    order_id_3: text(row.adv_sub3),
    order_id_4: text(row.adv_sub4),
    currency: text(row.currency),
    sale_amount: money(row.sale_amount),
    commission: money(row.payout),
    member_cashback: money(row.payoutNew),
    // `paid` reads as `approved`, as on the list's status filter.
    status: canonicalConversionStatus(row.conversion_status),
  };
  return ADMIN_V2_CONVERSION_EXPORT_COLUMNS.map((column) =>
    csvCell(cells[column]),
  ).join(',');
}

/** A stored scalar as text; anything else (an object, a missing field) is blank. */
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }
  return '';
}

/** The member's bare User ID: the stored `aff_sub1` without its prefix. */
function memberUserId(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.startsWith(MEMBER_PREFIX)
    ? trimmed.slice(MEMBER_PREFIX.length)
    : trimmed;
}

/** ISO 8601 UTC; a time that cannot be read is blank, never invented. */
function isoTime(value: unknown): string {
  const time =
    value instanceof Date
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? new Date(value)
        : undefined;
  return time && !Number.isNaN(time.getTime()) ? time.toISOString() : '';
}

/**
 * An amount cut to 2 decimals, never rounded (`cutMoney2`, #3106). A missing
 * or unreadable amount is blank: `cutMoney2` would read it as 0.00, which
 * the file would then claim the partner paid.
 */
function money(value: unknown): string {
  const amount =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN;
  return Number.isFinite(amount) ? cutMoney2(amount).toFixed(2) : '';
}
