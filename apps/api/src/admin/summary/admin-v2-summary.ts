import type {
  AdminV2MoneyTotal,
  AdminV2SummaryNone,
  AdminV2SummaryResponse,
} from '@gogocash/contracts';

import { cutMoney2 } from 'src/withdraw/cut-money';

/**
 * BE-02 (#4361): the one builder of the admin v2 summary block, the count
 * frames above a list (`packages/contracts/src/admin-v2-shared.ts`). Every
 * #4361 summary answers `{ summary: { counts, totals, items, asOf } }` through
 * this file (the rewards summary, #4177, builds the same shape itself until it
 * moves here), so the shape cannot drift between lists: the four keys always
 * present, a part a page does not use sent as `{}`, `asOf` the instant the
 * block was counted (ISO 8601), and money a THB total cut to 2 decimals, never
 * rounded.
 */

/**
 * Each read a summary makes is bounded at 5 s, like the rewards totals (#4177).
 */
export const ADMIN_V2_SUMMARY_MAX_TIME_MS = 5_000;

export type AdminV2SummaryParts<TCounts, TTotals, TItems> = {
  counts: TCounts;
  totals: TTotals;
  items: TItems;
};

/** `{ summary }` with exactly the four keys; nothing else in `parts` is sent. */
export function adminV2SummaryBlock<TCounts, TTotals, TItems>(
  parts: AdminV2SummaryParts<TCounts, TTotals, TItems>,
  asOf: Date,
): AdminV2SummaryResponse<
  AdminV2SummaryParts<TCounts, TTotals, TItems> & { asOf: string }
> {
  return {
    summary: {
      counts: parts.counts,
      totals: parts.totals,
      items: parts.items,
      asOf: asOf.toISOString(),
    },
  };
}

/** A part a page does not use: always sent, always a new `{}`. */
export function noSummaryPart(): AdminV2SummaryNone {
  return {};
}

/** A THB total in major units, cut to 2 decimals and never rounded. */
export function thbSummaryTotal(amount: number): AdminV2MoneyTotal {
  return { amount: cutMoney2(amount), currency: 'THB' };
}
