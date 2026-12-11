import type { AdminListCardFact } from "@/components/common/AdminListCard";
import type { DataWithdrawsList } from "@/types/api";

import { payoutAccountNameRows } from "./payoutAccountName";
import { paysBankAccount } from "./payoutDestination";
import {
  formatWithdrawAmount,
  formatWithdrawTransferCopyAmount,
  resolveWithdrawAmountBreakdown,
} from "./withdrawAmountBreakdown";

/**
 * #9005: the facts of one withdrawal card on a phone, in the order an admin
 * pays from a banking app: the amount to send, then where it goes. Each value
 * the admin pastes has its own copy button holding exactly the pasted text.
 * The amounts come from the same helpers as the desktop table's
 * WithdrawAmountCell, so both views always show the same figures.
 */

/** The text to copy, trimmed, or null when there is nothing to copy. */
function copyText(value: string | null | undefined): string | null {
  const text = value?.trim() ?? "";
  return text ? text : null;
}

/** An amount with its own currency code, or with none when the row has no
 * currency. Never THB by default (redesign checklist item 5). */
function withCode(amount: string, code: string): string {
  return code ? `${amount} ${code}` : amount;
}

/**
 * Transfer leads, drawn large: the figure that must leave the company bank
 * account. The copy is the bare amount (`2272.23`), since grouped digits
 * fail in most banking-app amount fields. The legs stay as one muted line.
 */
function transferFact(row: DataWithdrawsList): AdminListCardFact {
  const { ggc, mcb, fee, total, currency } =
    resolveWithdrawAmountBreakdown(row);
  const code = currency.trim();
  const legs = [
    `GGC ${withCode(formatWithdrawAmount(ggc, currency), code)}`,
    mcb === null
      ? null
      : `MCB ${withCode(formatWithdrawAmount(mcb, currency), code)}`,
    `Fee ${withCode(formatWithdrawAmount(fee, currency), code)}`,
  ].filter((leg): leg is string => leg !== null);

  return {
    label: "Transfer",
    emphasis: true,
    value: (
      <>
        <span className="block">
          {formatWithdrawAmount(total, currency)}
          {code ? (
            <span className="text-head-sm font-medium text-gray-600 dark:text-gray-400">
              {` ${code}`}
            </span>
          ) : null}
        </span>
        <span className="text-head-sm-desc mt-0.5 block font-normal text-gray-600 dark:text-gray-400">
          {legs.join(" · ")}
        </span>
      </>
    ),
    copy: formatWithdrawTransferCopyAmount(total, currency),
    copyTitle: "Copy transfer amount",
  };
}

/** A long identifier on its own line, breaking anywhere rather than
 * pushing the copy button off the card. */
function longId(text: string) {
  return <span className="font-mono break-all">{text}</span>;
}

function walletFacts(row: DataWithdrawsList): AdminListCardFact[] {
  const wallet = copyText(row.address);
  const hash = copyText(row.tx_hash);
  return [
    {
      label: "Wallet",
      value: wallet ? longId(wallet) : "N/A",
      copy: wallet,
      copyTitle: "Copy wallet address",
    },
    // A request not yet paid has no hash: no row rather than an N/A to read.
    ...(hash
      ? [
          {
            label: "Tx hash",
            value: longId(hash),
            copy: hash,
            copyTitle: "Copy transaction hash",
          },
        ]
      : []),
  ];
}

function bankFacts(row: DataWithdrawsList): AdminListCardFact[] {
  const account = copyText(row.account_number);
  return [
    // No copy: a banking app picks the bank from its own list.
    { label: "Bank", value: copyText(row.bank_name) ?? "N/A" },
    {
      label: "Account no.",
      value: account ? (
        <span className="tracking-wide tabular-nums">{account}</span>
      ) : (
        "N/A"
      ),
      copy: account,
      copyTitle: "Copy account number",
    },
    // The same split as the desktop table: a joined "Thai | English" name
    // cannot be pasted as a beneficiary name, so each half is its own row.
    // "N/A" is that helper's stand-in for a missing name: nothing to copy.
    ...payoutAccountNameRows(row.account_name).map((name) => ({
      label: name.label,
      value: name.value,
      copy: name.value === "N/A" ? null : name.value,
      copyTitle: name.copyTitle,
    })),
  ];
}

export function withdrawCardFacts(row: DataWithdrawsList): AdminListCardFact[] {
  return [
    transferFact(row),
    ...(paysBankAccount(row.method) ? bankFacts(row) : walletFacts(row)),
  ];
}
