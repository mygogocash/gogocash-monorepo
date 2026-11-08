/**
 * Pure reading of one withdrawal row for the Page 2 build (#3509): its pill,
 * payout kind, amount lines and payout destination. No React, no network.
 *
 * The amounts come from `resolveWithdrawAmountBreakdown`, the same cut-not-
 * rounded arithmetic the old page, the API summary and the SLA reminder use
 * (#3106), so the figure an admin pastes into the bank app is the same
 * everywhere.
 */
import {
  normalizeManualWithdrawCurrency,
  parseBilingualAccountName,
} from "@gogocash/contracts";

import {
  addWithdrawAmounts,
  formatWithdrawAmount,
  formatWithdrawTransferCopyAmount,
  resolveWithdrawAmountBreakdown,
} from "@/components/withdraw/withdrawAmountBreakdown";
import {
  isPayoutDetailsExpired,
  payoutDetailsClock,
} from "@/lib/withdrawRowDisplay";
import type { DataWithdrawsList } from "@/types/api";

import { EMPTY_VALUE } from "../format";
import type { StatusName, StatusTone } from "../ui/statusTones";

export type WithdrawPill =
  { status: StatusName } | { label: string; tone: StatusTone };

/** Stored status -> the guide's Withdraw pill (status-language.md). */
const PILLS: Record<string, StatusName> = {
  pending: "Pending",
  awaiting_payout_details: "Awaiting details",
  approved: "Approved",
  paid: "Paid",
  // Legacy spelling of a settled payout (#1351): read as paid.
  completed: "Paid",
  rejected: "Rejected",
  returned: "Returned",
  expired: "Expired",
};

export function canonicalStatus(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

/**
 * The status a piece shows for a row. The expiry job stores an ended request
 * as `rejected` with `rejection_code: "payout_details_expired"` (#3473), and
 * classic reads that as Expired, so the redesign does too (#4356).
 */
export function withdrawDisplayStatus(row: {
  status?: unknown;
  rejection_code?: unknown;
}): string {
  return isPayoutDetailsExpired(row.status, row.rejection_code)
    ? "expired"
    : canonicalStatus(row.status);
}

/** An unknown status keeps its own words on the neutral pill, never a settled colour. */
export function withdrawPill(raw: unknown): WithdrawPill {
  const status = PILLS[canonicalStatus(raw)];
  if (status) return { status };
  const text = typeof raw === "string" ? raw.trim().replace(/_/g, " ") : "";
  return {
    label: text ? text.charAt(0).toUpperCase() + text.slice(1) : "No status",
    tone: "neutral",
  };
}

/**
 * The pill as the Withdraw board colours it (Option2), which differs from the
 * guide's pick on two states: Rejected in `danger` on its own light fill, and
 * Awaiting details on a lighter blue. Those two fills are no token, so they
 * stay here rather than in the shared tones.
 */
const BOARD_TONES: Partial<Record<StatusName, StatusTone>> = {
  Pending: "warning",
  "Awaiting details": "info",
  Approved: "positive",
  Paid: "positive",
  Rejected: "danger",
  Returned: "returned",
};

const BOARD_FILLS: Partial<Record<StatusName, string>> = {
  // design-ok: #EAF0FB is the Withdraw board's Awaiting fill; no token carries it.
  "Awaiting details": "bg-[#EAF0FB] dark:bg-ggc-info-soft text-ggc-info",
  // design-ok: #FDEDE6 is the Withdraw board's Rejected fill; no token carries it.
  Rejected: "bg-[#FDEDE6] dark:bg-ggc-danger-soft text-ggc-danger",
  // design-ok: #EEF1EF is the panel board's Expired fill (2L); no token carries it.
  Expired: "bg-[#EEF1EF] dark:bg-ggc-subtle text-ggc-ink-muted",
};

export function withdrawBoardPill(raw: unknown): {
  label: string;
  tone: StatusTone;
  toneClass?: string;
} {
  const pill = withdrawPill(raw);
  if ("label" in pill) return pill;
  const toneClass = BOARD_FILLS[pill.status];
  return {
    label: pill.status,
    tone: BOARD_TONES[pill.status] ?? "neutral",
    ...(toneClass ? { toneClass } : {}),
  };
}

/**
 * "Order: GGC · Conversion IDs: 48211, 48230": which wallet the money came
 * from and the conversions behind it (the Withdraw board's Transfer cell).
 */
export function orderLine(row: DataWithdrawsList): string {
  const { ggc, mcb } = resolveWithdrawAmountBreakdown(row);
  const fromGgc = ggc > 0;
  const fromMcb = mcb !== null && mcb > 0;
  const source = fromGgc && fromMcb ? "GGC + MCB" : fromMcb ? "MCB" : "GGC";
  const ids = (row.conversion_id ?? []).filter((id) => id !== null);
  return `Order: ${source} · ${
    ids.length ? `Conversion IDs: ${ids.join(", ")}` : "No Conversion IDs"
  }`;
}

/**
 * The member cell's bold line: the username (D3 / #3667). Empty when the
 * account has none — the cell then shows the user ID alone (never the email).
 */
export function memberName(row: Pick<DataWithdrawsList, "user_id">): string {
  return row.user_id?.username?.trim() || "";
}

/**
 * Who a sentence names: the username, else the user ID, else "the member"
 * for a row whose account is gone. Never the email (D3 / #3667), and never
 * empty, so a confirmation cannot read "Approved 1,980.00 THB to ."
 */
export function memberWords(row: Pick<DataWithdrawsList, "user_id">): string {
  return memberName(row) || row.user_id?._id?.trim() || "the member";
}

/** Pending and Awaiting details are the only states a decision can change. */
export function isOpenRequest(raw: unknown): boolean {
  const status = canonicalStatus(raw);
  return status === "pending" || status === "awaiting_payout_details";
}

export type PayoutKind = "bank" | "promptpay" | "crypto";

/**
 * The API's method groups (#3523, #3524): PromptPay is a bank transfer whose
 * bank name starts with "PromptPay"; every other method is crypto.
 */
export function payoutKind(
  row: Pick<DataWithdrawsList, "method" | "bank_name">,
): PayoutKind {
  if (row.method !== "bank_transfer") return "crypto";
  return /^PromptPay/i.test(String(row.bank_name ?? "").trim())
    ? "promptpay"
    : "bank";
}

export function isBankTransfer(row: Pick<DataWithdrawsList, "method">) {
  return row.method === "bank_transfer";
}

/** The currency code printed after an amount. A bank transfer with none is THB. */
function rowCurrency(
  row: Pick<DataWithdrawsList, "currency" | "method">,
): string {
  const code = String(row.currency ?? "").trim();
  if (code) return normalizeManualWithdrawCurrency(code) ?? code;
  return row.method === "bank_transfer" ? "THB" : "";
}

/** "1,980.00 THB", or up to 6 decimals for a six-decimal row (#3106 owner call 3). */
function money(amount: number, currency: string): string {
  return `${formatWithdrawAmount(amount, currency)} ${currency}`.trimEnd();
}

/** The amount with commas and no code, for the breakdown line, at the row's precision. */
function figure(amount: number, currency: string): string {
  return formatWithdrawAmount(amount, currency);
}

export type AmountLines = {
  /** "1,980.00 THB": what the member receives (the bank-app paste). */
  transfer: string;
  /** The bare `1980.00` for the clipboard: grouped figures fail in bank apps. */
  transferCopy: string;
  /** "GGC 1,500.00 · MCB 500.00 · Fee 20.00" */
  breakdown: string;
  /** "2,000.00 THB": GGC + MCB, what left the member's wallet. */
  deducted: string;
  /** "GGC 1,500.00 + MCB 500.00" */
  deductedFrom: string;
  /** "− 20.00 THB" */
  fee: string;
  /** "30.00 fee − 10.00 coupon WDFEE10", or "" without a coupon. */
  feeWorking: string;
  /**
   * The coupon code at the end of `feeWorking` ("WDFEE10"), or "" when the
   * line names none. Drawn on its own so the page can mark it as personal
   * (#5862 P-L5).
   */
  coupon: string;
};

export function amountLines(row: DataWithdrawsList): AmountLines {
  const { ggc, mcb, fee, total } = resolveWithdrawAmountBreakdown(row);
  const currency = rowCurrency(row);
  const legs = [`GGC ${figure(ggc, currency)}`];
  if (mcb !== null) legs.push(`MCB ${figure(mcb, currency)}`);
  const discount = Number(row.withdraw_fee_discount);
  const base = Number(row.withdraw_fee_base);
  const coupon = String(row.coupon_code ?? "").trim();
  const feeWorking =
    Number.isFinite(discount) && discount > 0 && Number.isFinite(base)
      ? `${figure(base, currency)} fee − ${figure(discount, currency)} coupon${coupon ? ` ${coupon}` : ""}`
      : "";
  return {
    transfer: money(total, currency),
    transferCopy: formatWithdrawTransferCopyAmount(total, currency),
    breakdown: [...legs, `Fee ${figure(fee, currency)}`].join(" · "),
    deducted: money(addWithdrawAmounts([ggc, mcb ?? 0], currency), currency),
    deductedFrom: legs.join(" + "),
    fee: `− ${money(fee, currency)}`,
    feeWorking,
    coupon: feeWorking ? coupon : "",
  };
}

/** "0x7a3f…2c91e": a wallet that fits a table cell; the copy button keeps it whole. */
function shortWallet(address: string): string {
  const trimmed = address.trim();
  return trimmed.length > 14
    ? `${trimmed.slice(0, 6)}…${trimmed.slice(-5)}`
    : trimmed;
}

export type PayToLine = {
  label: string;
  value: string;
  mono?: boolean;
  copyLabel: string;
  /**
   * The member's own account details (number, names, wallet): marked with
   * `data-personal`, so "Copy for AI" removes them (#5862 P-L5).
   */
  personal?: true;
};

/**
 * The "Pay to" frame. A bank transfer gets bank, account number and the
 * account name; a joined "Thai | English" name is split so each half can be
 * pasted into a mobile-banking form. Crypto gets network, token and wallet.
 */
export function payToLines(row: DataWithdrawsList): PayToLine[] {
  if (isBankTransfer(row)) {
    const lines: PayToLine[] = [
      {
        label: "Bank name",
        value: row.bank_name?.trim() || EMPTY_VALUE,
        copyLabel: "Copy bank name",
      },
      {
        label: "Account number",
        value: row.account_number?.trim() || EMPTY_VALUE,
        mono: true,
        copyLabel: "Copy account number",
        personal: true,
      },
    ];
    const raw = row.account_name?.trim() ?? "";
    const { thaiName, englishName } = raw
      ? parseBilingualAccountName(raw)
      : { thaiName: "", englishName: "" };
    const thai = thaiName.trim();
    const english = englishName.trim();
    if (thai && english) {
      lines.push(
        {
          label: "Account name (TH)",
          value: thai,
          copyLabel: "Copy account name (TH)",
          personal: true,
        },
        {
          label: "Account name (EN)",
          value: english,
          copyLabel: "Copy account name (EN)",
          personal: true,
        },
      );
    } else {
      lines.push({
        label: "Account name",
        value: thai || english || raw || EMPTY_VALUE,
        copyLabel: "Copy account name",
        personal: true,
      });
    }
    return lines;
  }
  const lines: PayToLine[] = [];
  const chain = String(row.chain ?? "")
    .trim()
    .toUpperCase();
  if (chain) {
    lines.push({ label: "Network", value: chain, copyLabel: "Copy network" });
  }
  const token = rowCurrency(row);
  if (token) {
    lines.push({ label: "Token", value: token, copyLabel: "Copy token" });
  }
  lines.push({
    label: "Recipient wallet",
    value: row.address?.trim() || EMPTY_VALUE,
    mono: true,
    copyLabel: "Copy recipient wallet",
    personal: true,
  });
  return lines;
}

/** The table's "Pay to" cell: the destination name over its reference. */
export function payToSummary(row: DataWithdrawsList): {
  name: string;
  reference: string;
  /** The full value behind the reference, for its copy button. */
  copyValue: string;
  manual: boolean;
} {
  if (isBankTransfer(row)) {
    const account = row.account_number?.trim() ?? "";
    return {
      name: row.bank_name?.trim() || EMPTY_VALUE,
      reference: account || EMPTY_VALUE,
      copyValue: account,
      manual: false,
    };
  }
  const token = rowCurrency(row);
  const chain = String(row.chain ?? "")
    .trim()
    .toUpperCase();
  const address = row.address?.trim() ?? "";
  const asset =
    [token, chain].filter(Boolean).join(" on ") || row.method || "Crypto";
  return {
    // Crypto payouts go to the member's MiniPay wallet on CELO (the board).
    name: chain === "CELO" ? `MiniPay · ${asset}` : asset,
    reference: address ? shortWallet(address) : EMPTY_VALUE,
    copyValue: address,
    manual: row.withdraw_mode === "manual",
  };
}

/** The payout correction fields, as the member sees them. */
const CORRECTION_FIELD_LABELS: Record<string, string> = {
  account_number: "Account number",
  account_name: "Account name",
  bank_name: "Bank name",
};

export function correctionFieldsText(fields: readonly string[] | undefined) {
  const labels = (fields ?? [])
    .map((field) => CORRECTION_FIELD_LABELS[field] ?? field)
    .filter(Boolean);
  return labels.length ? labels.join(", ") : EMPTY_VALUE;
}

/**
 * The exact payout tuple a manual (MiniPay) withdrawal is marked paid
 * against, built the way `ManualWithdrawMarkPaid` builds it: the server
 * compares this acknowledgement with the pending record before it accepts a
 * tx hash. `null` when the record cannot be paid as it stands.
 */
export type ManualPayoutTuple = {
  chain: "CELO";
  currency: "USDT" | "USDC" | "cUSD";
  amount: number;
  recipient: string;
};

export function manualPayoutTuple(
  row: DataWithdrawsList,
): ManualPayoutTuple | null {
  const currency = normalizeManualWithdrawCurrency(row.currency);
  const amount = Number(row.amount_net);
  const recipient = String(row.address ?? "")
    .trim()
    .toLowerCase();
  const chain = String(row.chain ?? "")
    .trim()
    .toUpperCase();
  if (
    chain !== "CELO" ||
    currency === null ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !/^0x[0-9a-f]{40}$/.test(recipient)
  ) {
    return null;
  }
  return { chain: "CELO", currency, amount, recipient };
}

export type PayoutExpiry = {
  /**
   * "Expires in 14 days", "Expires in 1 day", "Expires today", then "Deadline
   * passed" until the job ends the request. Null while no deadline is stored.
   */
  countdown: string | null;
  /** The last day the member can update on, a Bangkok day: "29/10/2026". */
  lastDay: string | null;
  /** When the member was asked, in the viewer's time: "13/10/2026 20:10". */
  askedAt: string | null;
};

type PayoutDates = Pick<
  DataWithdrawsList,
  "payout_correction_requested_at" | "payout_correction_expires_at"
>;

/**
 * The payout-details deadline on an Awaiting details request or an Expired
 * record (#3473, #4356), read the way the classic page reads it
 * (`payoutDetailsClock`): the last day is the Bangkok day of the deadline the
 * daily expiry job stored, minus 1 ms, which is the day the member's notice
 * states, and the countdown counts Bangkok days to it. Never the ask plus 15
 * days: the job stamps the deadline at its first run after the ask and
 * restarts it when a notice did not go out, so a computed day is usually a
 * day early. With no stored deadline there is no countdown and no date.
 *
 * Callers pick the statuses: a member's fix and an admin's decision leave both
 * dates on the row. `null` when the row has neither date.
 */
export function payoutExpiry(
  row: PayoutDates,
  now: Date = new Date(),
): PayoutExpiry | null {
  const clock = payoutDetailsClock(row, now);
  if (!clock) return null;
  return {
    countdown: clock.deadline?.countdown ?? null,
    lastDay: clock.deadline?.lastDay ?? null,
    askedAt: clock.asked,
  };
}

/**
 * The caption lines under an Awaiting details pill in the list (#3473,
 * #4356): the countdown to the stored deadline, then the day the member was
 * asked. Only a request still waiting on the member shows them.
 */
export function awaitingStatusLines(
  row: PayoutDates & Pick<DataWithdrawsList, "status" | "rejection_code">,
  now: Date = new Date(),
): string[] {
  if (withdrawDisplayStatus(row) !== "awaiting_payout_details") return [];
  const clock = payoutDetailsClock(row, now);
  if (!clock) return [];
  return [
    clock.deadline?.countdown ?? null,
    clock.askedDay ? `Asked ${clock.askedDay}` : null,
  ].filter((line): line is string => line !== null);
}

/** Only a pending manual payout is marked paid; every other row has no such action. */
export function isManualPayoutDue(row: DataWithdrawsList): boolean {
  return (
    row.withdraw_mode === "manual" && canonicalStatus(row.status) === "pending"
  );
}
