import CopyButton from "@/components/ui/CopyButton";

import {
  formatWithdrawAmount,
  formatWithdrawTransferCopyAmount,
  resolveWithdrawAmountBreakdown,
  type WithdrawAmountBreakdownInput,
} from "./withdrawAmountBreakdown";

// The three legs are supporting detail, so they take the same muted treatment
// as the row's other secondary metadata (e.g. "ID: u2"). Only Transfer — the
// figure that must leave the company bank account — keeps full contrast.
const LEG_LINE = "text-sm text-gray-500 dark:text-gray-400";
const TRANSFER_LINE = "text-sm font-semibold text-gray-900 dark:text-gray-100";

/**
 * The four figures an operator reads before releasing a payout. The MCB line is
 * rendered ONLY when the request actually included a MyCashback leg — a member
 * with no MyCashback (or a 0 THB balance) sees no MCB row at all.
 *
 * "Transfer" is the amount to send to the member. It is not the wallet
 * deduction (wallet = transfer + fee).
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
        GGC: {formatWithdrawAmount(ggc, currency)} {currency}
      </p>
      {mcb !== null && (
        <p className={LEG_LINE}>
          MCB: {formatWithdrawAmount(mcb, currency)} {currency}
        </p>
      )}
      <p className={LEG_LINE}>
        Fee: {formatWithdrawAmount(fee, currency)} {currency}
      </p>
      <p className={`flex flex-wrap items-center gap-1 ${TRANSFER_LINE}`}>
        Transfer: {formatWithdrawAmount(total, currency)} {currency}
        <CopyButton
          title="Copy transfer amount"
          value={formatWithdrawTransferCopyAmount(total, currency)}
        />
      </p>
    </>
  );
}
