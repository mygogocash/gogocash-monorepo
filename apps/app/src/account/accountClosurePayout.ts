import { cutMoney2, isPromptPayBankName } from "@gogocash/contracts";

import type { CopyValues } from "@mobile/i18n/messages";

/**
 * #3113 decision 17 (founder, 30 Oct 2026: "B, with A's screen first"). Before
 * a member deletes their account, the delete step shows their Confirmed
 * balance and "Withdraw first", read from GET /withdraw/account-closure-payout
 * (#4740). The app never works out the balance, the minimum or the switch.
 */
export const ACCOUNT_CLOSURE_PAYOUT_PATH = "/withdraw/account-closure-payout";

/** The reasons the answer can carry; the server's other reasons are filing-only. */
const ANSWER_REASONS = [
  "no_balance",
  "below_minimum",
  "already_filed",
  "no_bank_method",
  "payout_details_invalid",
  "withdrawals_paused",
  "wallet_frozen",
  "no_bank_rail",
  "anonymized",
] as const;

export type AccountClosurePayoutReason = (typeof ANSWER_REASONS)[number];

/** Answered before the balance is read: amount 0 and no minimum, so no figure. */
const NOT_READ_REASONS = new Set<AccountClosurePayoutReason>([
  "wallet_frozen",
  "no_bank_rail",
  "anonymized",
]);

const ACCOUNT_LAST4 = /^\d{4}$/;

/** What the step keeps from the answer: only what it shows. */
export type AccountClosurePayoutAnswer = {
  readonly amount: number;
  readonly minWithdraw: number | null;
  readonly reason: AccountClosurePayoutReason | null;
  /** Exactly 4 digits, or null. Any other value is dropped and never shown. */
  readonly accountLast4: string | null;
  /** The saved method is a PromptPay ID, not a bank account number. */
  readonly promptPay: boolean;
  /** Deleting now would file this payout (the switch is on, the plan payable). */
  readonly filesOnDelete: boolean;
};

export type ClosurePayoutStepState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly answer: AccountClosurePayoutAnswer };

/** Word for word for tc(); {amount}, {last4} and {minimum} are filled after it. */
export const CLOSURE_PAYOUT_COPY = {
  checking: "Checking your cashback balance…",
  checkFailed: "We couldn't check your cashback balance",
  withdrawAny: "Withdraw any cashback before you delete your account.",
  withdrawFirst: "Withdraw first",
  balanceNow: "Your balance now: {amount}",
  sendsToBank:
    "If you delete your account, we'll send your balance to your bank account ending {last4}, with no fee.",
  sendsToPromptPay:
    "If you delete your account, we'll send your balance to your PromptPay ID ending {last4}, with no fee.",
  sendsToSavedBank:
    "If you delete your account, we'll send your balance to your saved bank account, with no fee.",
  withdrawBalance: "Withdraw your balance before you delete your account.",
  underMinimum:
    "It's under the {minimum} minimum, so it can't be withdrawn or paid out.",
  alreadyRequested:
    "A deletion payout was already requested for this account, so this balance won't be sent automatically. Withdraw it before you delete your account.",
  paused:
    "Withdrawals are paused right now. Withdraw your balance once they reopen, before you delete your account.",
  walletOnHold:
    "Your wallet is on hold. Contact support before you delete your account.",
} as const;

type CopyLine = { readonly text: string; readonly values?: CopyValues };

/** One balance box: an optional bold line, the body, and "Withdraw first". */
export type ClosurePayoutNotice = {
  readonly title: CopyLine | null;
  readonly body: CopyLine;
  readonly withdrawFirst: boolean;
};

function isMoney(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isAnswerReason(value: unknown): value is AccountClosurePayoutReason {
  return (
    typeof value === "string" &&
    (ANSWER_REASONS as readonly string[]).includes(value)
  );
}

/**
 * The server's answer, checked field by field. Null for anything that is not a
 * well-formed answer: the step then says it could not check the balance, never
 * a figure it cannot stand behind.
 */
export function parseAccountClosurePayoutAnswer(
  payload: unknown,
): AccountClosurePayoutAnswer | null {
  if (!payload || typeof payload !== "object") return null;
  const raw = payload as Record<string, unknown>;
  const amount = raw.amount;
  const payable = raw.payable;
  const filesOnDelete = raw.files_on_delete;
  const minimum = raw.min_withdraw;
  const rawReason = raw.reason;
  const reason: AccountClosurePayoutReason | null | undefined =
    rawReason === null
      ? null
      : isAnswerReason(rawReason)
        ? rawReason
        : undefined;
  if (!isMoney(amount) || raw.currency !== "THB") return null;
  if (typeof payable !== "boolean" || typeof filesOnDelete !== "boolean") {
    return null;
  }
  if (reason === undefined) return null;
  // The server's rules: payable exactly when there is no reason; only a
  // payable plan files.
  if (payable !== (reason === null) || (filesOnDelete && !payable)) {
    return null;
  }
  let minWithdraw: number | null = null;
  if (isMoney(minimum)) {
    minWithdraw = minimum;
  } else if (
    minimum !== null ||
    reason === null ||
    !NOT_READ_REASONS.has(reason)
  ) {
    // The minimum is missing only where the balance was not read.
    return null;
  }
  const bank =
    raw.bank && typeof raw.bank === "object"
      ? (raw.bank as Record<string, unknown>)
      : null;
  if (payable && !bank) return null;
  const last4 = bank ? bank.account_last4 : null;
  const bankName = bank ? bank.bank_name : null;
  return {
    amount,
    minWithdraw,
    reason,
    // Privacy: only ever 4 digits; anything else the server sends is dropped.
    accountLast4:
      typeof last4 === "string" && ACCOUNT_LAST4.test(last4) ? last4 : null,
    promptPay: typeof bankName === "string" && isPromptPayBankName(bankName),
    filesOnDelete,
  };
}

/** "฿1,234.50": the wallet's THB format, cut to 2 decimals, never rounded. */
function formatThb(amount: number): string {
  return `฿${cutMoney2(amount).toLocaleString("en-US", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  })}`;
}

function sendsLine(answer: AccountClosurePayoutAnswer): CopyLine {
  if (!answer.accountLast4) {
    return { text: CLOSURE_PAYOUT_COPY.sendsToSavedBank };
  }
  return {
    text: answer.promptPay
      ? CLOSURE_PAYOUT_COPY.sendsToPromptPay
      : CLOSURE_PAYOUT_COPY.sendsToBank,
    values: { last4: answer.accountLast4 },
  };
}

function readyNotice(
  answer: AccountClosurePayoutAnswer,
): ClosurePayoutNotice | null {
  // A reading, not a promise (slice 2 review L1): the display rate can be up
  // to 24 h old, so the figure is the balance now.
  const balanceNow: CopyLine = {
    text: CLOSURE_PAYOUT_COPY.balanceNow,
    values: { amount: formatThb(answer.amount) },
  };
  if (answer.reason === null) {
    if (!answer.filesOnDelete) {
      // The switch is off: nothing here promises a payout on deletion.
      return {
        title: balanceNow,
        body: { text: CLOSURE_PAYOUT_COPY.withdrawBalance },
        withdrawFirst: true,
      };
    }
    return { title: balanceNow, body: sendsLine(answer), withdrawFirst: true };
  }
  // Not payable: the answer does not say whether the switch is on, so these
  // lines never mention a payout on deletion.
  switch (answer.reason) {
    case "no_balance":
    case "anonymized":
      return null;
    case "wallet_frozen":
      return {
        title: null,
        body: { text: CLOSURE_PAYOUT_COPY.walletOnHold },
        withdrawFirst: false,
      };
    case "no_bank_rail":
      return {
        title: null,
        body: { text: CLOSURE_PAYOUT_COPY.withdrawAny },
        withdrawFirst: true,
      };
    case "below_minimum":
      return {
        title: balanceNow,
        body: {
          text: CLOSURE_PAYOUT_COPY.underMinimum,
          values: { minimum: formatThb(answer.minWithdraw ?? 0) },
        },
        withdrawFirst: false,
      };
    case "already_filed":
      return {
        title: balanceNow,
        body: { text: CLOSURE_PAYOUT_COPY.alreadyRequested },
        withdrawFirst: true,
      };
    case "withdrawals_paused":
      return {
        title: balanceNow,
        body: { text: CLOSURE_PAYOUT_COPY.paused },
        withdrawFirst: false,
      };
    case "no_bank_method":
    case "payout_details_invalid":
      return {
        title: balanceNow,
        body: { text: CLOSURE_PAYOUT_COPY.withdrawBalance },
        withdrawFirst: true,
      };
  }
}

/**
 * What the delete step shows for the balance, or null for nothing. No figure
 * while reading, after a failed read, or where the server did not read the
 * balance (wallet_frozen, no_bank_rail, anonymized).
 */
export function closurePayoutNotice(
  state: ClosurePayoutStepState,
): ClosurePayoutNotice | null {
  switch (state.kind) {
    case "idle":
      return null;
    case "loading":
      return {
        title: null,
        body: { text: CLOSURE_PAYOUT_COPY.checking },
        withdrawFirst: false,
      };
    case "error":
      return {
        title: { text: CLOSURE_PAYOUT_COPY.checkFailed },
        body: { text: CLOSURE_PAYOUT_COPY.withdrawAny },
        withdrawFirst: true,
      };
    case "ready":
      return readyNotice(state.answer);
  }
}
