import { sumMoneyLines } from "@gogocash/contracts";

import { OPEN_MONEY_STATUSES } from "./conversionStatusWords";

/**
 * A member's money still waiting on partners, in THB (#5503): pending plus
 * yet to consume (a travel booking before its stay), each line cut to 2
 * decimals and summed without float drift, as the dashboard counts it.
 */
export function memberPendingTHB(
  totals:
    readonly { status: string; totalTHB?: number | null }[] | null | undefined,
): number {
  return sumMoneyLines(
    (totals ?? [])
      .filter((row) =>
        OPEN_MONEY_STATUSES.includes(row.status.trim().toLowerCase()),
      )
      .map((row) =>
        typeof row.totalTHB === "number" && Number.isFinite(row.totalTHB)
          ? row.totalTHB
          : 0,
      ),
  );
}
