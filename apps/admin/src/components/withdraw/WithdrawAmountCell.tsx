import { formatPrice } from "@/utils/helper";

import {
  resolveWithdrawAmountBreakdown,
  type WithdrawAmountBreakdownInput,
} from "./withdrawAmountBreakdown";

// The three legs are supporting detail, so they take the same muted treatment
// as the row's other secondary metadata (e.g. "ID: u2"). Only the Total — the
// figure that actually leaves the account — keeps full contrast.
const LEG_LINE = "text-sm text-gray-500 dark:text-gray-400";
const TOTAL_LINE = "text-sm font-semibold text-gray-900 dark:text-gray-100";

/**
 * The four figures an operator reads before releasing a payout. The MCB line is
 * rendered ONLY when the request actually included a MyCashback leg — a member
 * with no MyCashback (or a 0 THB balance) sees no MCB row at all.
 */
export default function WithdrawAmountCell({
  row,
}: {
  row: WithdrawAmountBreakdownInput;
}) {
  const { ggc, mcb, fee, total, currency } =
    resolveWithdrawAmountBreakdown(row);

  return (
    <>
      <p className={LEG_LINE}>
        GGC: {formatPrice(ggc)} {currency}
      </p>
      {mcb !== null && (
        <p className={LEG_LINE}>
          MCB: {formatPrice(mcb)} {currency}
        </p>
      )}
      <p className={LEG_LINE}>
        Fee: {formatPrice(fee)} {currency}
      </p>
      <p className={TOTAL_LINE}>
        Total: {formatPrice(total)} {currency}
      </p>
    </>
  );
}
