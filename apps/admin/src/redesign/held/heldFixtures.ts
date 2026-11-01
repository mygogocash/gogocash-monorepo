import type {
  HeldConversionList,
  HeldConversionRow,
} from "@/lib/api/moneyOperationsApi";
import {
  HELD_BOARD_ROW_OVERRIDES,
  HELD_BOARD_SUMMARY,
  HELD_EMPTY_SUMMARY,
  HELD_ROW_DEFAULTS,
} from "@/lib/mockHeldConversions";

/**
 * Held conversions as GET /admin/money-operations/held-conversions sends them
 * (#2889), for page 17's tests (#4202). The values live in mockHeldConversions
 * (the mock's `held-conversions:board` state), which must import nothing;
 * the annotations here type every one of them against the API at compile
 * time. Rows 90411, 90418, 90452 and 90467 match mockApiCore's own list in
 * shop, payout, reason, click proof and release.
 */
export function heldRow(
  overrides: Partial<HeldConversionRow> = {},
): HeldConversionRow {
  return { ...HELD_ROW_DEFAULTS, ...overrides };
}

/** The boards' ten rows in the server's order (oldest held first). */
export const BOARD_ROWS: readonly HeldConversionRow[] =
  HELD_BOARD_ROW_OVERRIDES.map((row) => heldRow(row));

/** The list answer for BOARD_ROWS; mockHeldConversions.test.ts checks the totals. */
export const boardList: HeldConversionList = {
  ...HELD_BOARD_SUMMARY,
  rows: [...BOARD_ROWS],
};

/** Nothing held: the shape the server sends for zero rows. */
export const emptyList: HeldConversionList = {
  ...HELD_EMPTY_SUMMARY,
  rows: [],
};
