import type {
  HeldConversionList,
  HeldConversionPreview,
  HeldConversionRow,
  Preview,
} from "@/lib/api/moneyOperationsApi";
import {
  HELD_BOARD_REVIEW,
  HELD_BOARD_ROW_OVERRIDES,
  HELD_BOARD_SUMMARY,
  HELD_EMPTY_SUMMARY,
  HELD_KEEP_EFFECT,
  HELD_ROW_DEFAULTS,
  keepRefusal,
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

/**
 * #5185: the same rows as page 17's list sends them (`include_review`), with
 * each row's member, D3 name and click proof.
 */
export const BOARD_REVIEW_ROWS: readonly HeldConversionRow[] =
  HELD_BOARD_ROW_OVERRIDES.map((row) =>
    heldRow({ ...row, ...HELD_BOARD_REVIEW[row.conversion_id] }),
  );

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

/**
 * POST /admin/money-operations/held-conversions/preview's answer for a row
 * (#4202 slice 2): the row as the server sees it now, plus what Keep would
 * do; Keep is off for a closed hold and for a row already kept (#5218).
 * `token` null leaves the token out: an answer the page must not act on.
 */
export function heldPreview(
  row: HeldConversionRow,
  token: string | null = `tok-${String(row.conversion_id)}-aaaaaaaa`,
  expiresAt = "2026-11-01T10:15:00.000Z",
): Preview<HeldConversionPreview> {
  return {
    ...(token === null ? {} : { preview_token: token }),
    expires_at: expiresAt,
    summary: {
      ...row,
      keep: {
        possible: keepRefusal(row) === null,
        effect: HELD_KEEP_EFFECT,
        refusal: keepRefusal(row),
      },
    },
  };
}
