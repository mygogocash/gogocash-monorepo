import {
  ADMIN_V2_STRANDED_LIST_LIMIT,
  ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH,
  ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE,
  type AdminV2StrandedAccount,
  type AdminV2StrandedAccountsResponse,
} from "@gogocash/contracts";

import { STRANDED_SEARCH_NOT_APPLIED_MESSAGE } from "@/lib/api/adminV2MoneyHomeApi";
import type {
  ApplyResult,
  ConfirmFields,
  MoneyAmounts,
  MyCashbackClaimant,
  MyCashbackPreviewSummary,
  Preview,
} from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor, type Permission } from "@/lib/rbac";

import { EMPTY_VALUE, formatMoney } from "../format";
import type { SummaryTotal } from "../ui/SummaryFrames";

/*
 * MyCashback contested, redesign page 14 (#4197): the rules the page draws
 * from, kept out of the components so each is tested on its own. The server
 * decides every one of them (admin-money-operations.service.ts); the page
 * mirrors them only so an admin is never offered a control the server would
 * refuse. Money stays the server's exact decimal text: it is cut to 2
 * decimals as text, never rounded, never turned into a float and never added
 * up here.
 */

/** The API's reason rule (MoneyOperationConfirmDto): 10 to 500 characters, trimmed. */
export const REASON_MIN = 10;
export const REASON_MAX = 500;

/** Ticket decision 2: every Link reads this while the linking switch is off. */
const SWITCHED_OFF = "Linking is switched off on the server";

/** An answer the page cannot act on: no token, or a preview for someone else. */
const NOTHING_TO_CONFIRM =
  "The server sent no preview to confirm. Close this and open it again.";

const NUMBER = new Intl.NumberFormat("en-US");

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Who may preview and link: the API's own gate. The list, preview and
 * adjudicate routes are `@Roles('approver')` with
 * `@RequirePermission('withdraw:approve')`, and the service answers head
 * office only. A built-in role passes on rank alone (Admin, Super Admin); a
 * custom role passes only with withdraw:approve. The Accountant holds
 * withdraw:approve but ranks as viewer, so it is refused, as the API refuses it.
 */
export function mayLinkContested(
  isHq: boolean,
  apiRole: unknown,
  can: (permission: Permission) => boolean,
): boolean {
  return (
    isHq &&
    meetsApiRoleFloor(apiRole, "approver", () => can("withdraw:approve"))
  );
}

/** The server's words for a refusal or a failed read, as they came. */
export function serverWords(error: unknown): string {
  return getApiErrorMessage(error, "The server did not answer.");
}

/** A 403: the server refused, and trying again cannot change its answer. */
export function isRefusal(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { status?: unknown }).status === 403
  );
}

/**
 * True when the server answered (any HTTP status). The admin axios client
 * rejects with the response itself, which carries `status`; a raw AxiosError
 * carries `response.status`; a network failure is a plain Error with
 * neither. After an answer the next Link is a new attempt with a new
 * preview; after no answer the retry keeps the key and the token, so the
 * server replays the first run instead of acting twice.
 */
export function hasServerAnswer(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (typeof (error as { status?: unknown }).status === "number") return true;
  const response = (error as { response?: { status?: unknown } | null })
    .response;
  return typeof response?.status === "number";
}

/* ---------- Money: the server's text, cut, never added ---------- */

/** Plain decimal text: the whole part, then up to 2 decimals kept; the rest is dropped. */
const TO_SATANG = /^(\d+)(\.\d{1,2})?\d*$/;

/**
 * "1234.567" > "1234.56": cut to 2 decimals as text, never rounded (#3106)
 * and never a float. Balances on this page are never negative (the server
 * lists THB above 0), so anything that is not plain decimal text is null.
 */
export function cutToSatang(text: string): string | null {
  const match = TO_SATANG.exec(text.trim());
  return match ? `${match[1]}${match[2] ?? ""}` : null;
}

/** "1,234.56 THB" from the server's text, cut; the kit's empty mark when it is not plain decimal text. */
export function thbText(text: string | null | undefined): string {
  const cut = typeof text === "string" ? cutToSatang(text) : null;
  return cut === null ? EMPTY_VALUE : formatMoney(cut, "THB");
}

/** "1,234.56": the same cut figure with no currency, for a frame whose unit says THB. */
export function thbFigure(text: string | null | undefined): string {
  const cut = typeof text === "string" ? cutToSatang(text) : null;
  return cut === null ? EMPTY_VALUE : formatMoney(cut, "").trim();
}

/** "120.50 THB · 7.50 USD": each currency as the server sent it, cut, never summed. */
export function amountsText(amounts: MoneyAmounts | undefined): string {
  const entries = Object.entries(amounts ?? {});
  if (entries.length === 0) return EMPTY_VALUE;
  return entries
    .map(([currency, amount]) => {
      const cut = cutToSatang(amount);
      return cut === null
        ? `${EMPTY_VALUE} ${currency}`
        : formatMoney(cut, currency);
    })
    .join(" · ");
}

/** Non-negative plain decimal text, split for comparing. */
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

function decimalParts(
  text: string,
): { whole: string; fraction: string } | null {
  const match = DECIMAL.exec(text.trim());
  if (!match) return null;
  return {
    whole: match[1].replace(/^0+(?=\d)/, ""),
    fraction: (match[2] ?? "").replace(/0+$/, ""),
  };
}

/**
 * The exact order of two balances written as decimal text, with no float:
 * below 0 when a < b. Text that is not a plain decimal sorts below every
 * decimal.
 */
export function compareDecimalText(a: string, b: string): number {
  const left = decimalParts(a);
  const right = decimalParts(b);
  if (!left || !right) return (left ? 1 : 0) - (right ? 1 : 0);
  if (left.whole.length !== right.whole.length) {
    return left.whole.length - right.whole.length;
  }
  if (left.whole !== right.whole) return left.whole < right.whole ? -1 : 1;
  const width = Math.max(left.fraction.length, right.fraction.length);
  const l = left.fraction.padEnd(width, "0");
  const r = right.fraction.padEnd(width, "0");
  if (l === r) return 0;
  return l < r ? -1 : 1;
}

/**
 * Board 1A's "largest balance first". The server sends at most 200 accounts
 * by account ID; this orders those. Ties keep the server's order, because the
 * sort is stable.
 */
export function largestBalanceFirst(
  rows: readonly AdminV2StrandedAccount[],
): AdminV2StrandedAccount[] {
  return [...rows].sort((a, b) =>
    compareDecimalText(b.balance_thb, a.balance_thb),
  );
}

/* ---------- Contact details: masked by the server, masked again here ---------- */

/**
 * "***5678". The server sends the last 4 characters only (maskTail); the page
 * cuts again as it draws, so a full number can never reach the screen even if
 * an answer one day carries one. "(none)" or nothing reads as the empty mark.
 */
export function maskedPhone(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (raw === "" || raw === "(none)") return EMPTY_VALUE;
  return `***${raw.slice(-4)}`;
}

/** "s***@example.com": the first character and the domain, as the server's maskEmail; the empty mark otherwise. */
export function maskedEmail(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  const at = raw.indexOf("@");
  if (at < 1) return EMPTY_VALUE;
  return `${raw.slice(0, 1)}***@${raw.slice(at + 1)}`;
}

/** How the page names an account: its buyer ID, else its MyCashback account ID. */
export function accountLabel(account: {
  account_id: string;
  buyer_id: string | null;
}): string {
  return account.buyer_id?.trim() || account.account_id;
}

/* ---------- Board 1A ---------- */

/** Board 1A's two frames, from the server's totals for every account, never the rows added up. */
export function contestedFrames(
  list: Pick<AdminV2StrandedAccountsResponse, "total" | "total_thb">,
): SummaryTotal[] {
  return [
    {
      label: "Accounts with no owner",
      value: NUMBER.format(list.total),
      unit: list.total === 1 ? "account" : "accounts",
    },
    {
      label: "Money in them",
      value: thbFigure(list.total_thb),
      unit: "THB",
    },
  ];
}

/** The count beside a list title: "5 accounts", or "200 of 245 accounts" past the cut. */
export function countLine(
  list: Pick<AdminV2StrandedAccountsResponse, "rows" | "total" | "truncated">,
): string {
  const noun = list.total === 1 ? "account" : "accounts";
  return list.truncated
    ? `${NUMBER.format(list.rows.length)} of ${NUMBER.format(list.total)} ${noun}`
    : `${NUMBER.format(list.total)} ${noun}`;
}

/** The line under the list title: its order, and the 200-row cut in words when more matched. */
export function listLine(
  list: Pick<AdminV2StrandedAccountsResponse, "total" | "truncated">,
): string {
  if (!list.truncated) return "Largest balance first.";
  return `Largest balance first. More than ${ADMIN_V2_STRANDED_LIST_LIMIT} accounts match, so only the first ${ADMIN_V2_STRANDED_LIST_LIMIT} by account ID are listed. The frames count all ${NUMBER.format(list.total)}.`;
}

/* ---------- Board 1B: one member ---------- */

export function yesNo(value: boolean): string {
  return value ? "Yes" : "No";
}

/** A member card's Account fact, from the server's own flags: a user record it could not find never reads "Active". */
export function memberAccountWords(
  member: Pick<MyCashbackClaimant, "exists" | "disabled">,
): string {
  if (!member.exists) return "Not found";
  return member.disabled ? "Disabled" : "Active";
}

/** "2 withdrawals · 120.50 THB", or "None". */
export function paidWithdrawalsText(
  claimant: Pick<
    MyCashbackClaimant,
    "settled_withdrawals" | "settled_amount_by_currency"
  >,
): string {
  const count = claimant.settled_withdrawals;
  if (!(count > 0)) return "None";
  return `${NUMBER.format(count)} ${count === 1 ? "withdrawal" : "withdrawals"} · ${amountsText(claimant.settled_amount_by_currency)}`;
}

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** "14/03/2025 · 09:30" in Bangkok (UTC+7, no daylight saving), whatever the browser's zone; the empty mark otherwise. */
export function bangkokLine(iso: string | null | undefined): string {
  if (!iso) return EMPTY_VALUE;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return EMPTY_VALUE;
  const local = new Date(time + BANGKOK_OFFSET_MS).toISOString();
  return `${local.slice(8, 10)}/${local.slice(5, 7)}/${local.slice(0, 4)} · ${local.slice(11, 16)}`;
}

/* ---------- Link: whether, what it pins, what it sends ---------- */

export type LinkState = { kind: "on" } | { kind: "off"; reason: string };

/** Refusal codes in words, for an answer that carries no sentence. */
const REFUSAL_WORDS: Record<string, string> = {
  account_already_owned: "Another member is already linked to this account.",
  user_already_linked: "This member already holds a MyCashback link.",
  settled_history_names_another_user:
    "Paid withdrawals from this account name someone else.",
  user_gained_link:
    "This member got a MyCashback link while you were deciding. Nothing was written.",
};

/** A refusal code in words; an unknown code shows as it came. */
export function refusalWords(code: unknown): string {
  const text = textOf(code);
  if (!text) return "The server gave no reason.";
  return REFUSAL_WORDS[text] ?? text;
}

/**
 * One member card's Link, checked in this order: the switch (so every Link
 * reads the same line while it is off), the switch read still in flight,
 * then this member's preview: failed (the server's words), not answered yet,
 * refused (the server's words, board 1D), the preview's own switch, and an
 * answer the page cannot act on. Only a preview that carries a token for
 * this very member turns Link on.
 */
export function linkState(input: {
  switchOff: boolean;
  switchPending: boolean;
  userId: string;
  preview: {
    data: Preview<MyCashbackPreviewSummary> | undefined;
    error: unknown;
  };
}): LinkState {
  if (input.switchOff) return { kind: "off", reason: SWITCHED_OFF };
  if (input.switchPending) {
    return { kind: "off", reason: "Checking the linking switch" };
  }
  const { data, error } = input.preview;
  if (error) return { kind: "off", reason: serverWords(error) };
  if (!data) return { kind: "off", reason: "Checking this member" };
  const verdict = data.summary.verdict;
  if (verdict && !verdict.ok) {
    return {
      kind: "off",
      reason: textOf(verdict.message) || refusalWords(verdict.refusal),
    };
  }
  if (data.summary.apply_enabled !== true) {
    return { kind: "off", reason: SWITCHED_OFF };
  }
  if (
    !verdict ||
    !data.preview_token ||
    data.summary.subject_user_id !== input.userId
  ) {
    return { kind: "off", reason: NOTHING_TO_CONFIRM };
  }
  return { kind: "on" };
}

/**
 * What the confirm acts on, copied from one member's preview when its Link
 * is pressed, with a fresh idempotency key. It is never read again from the
 * list or a later preview, so Link cannot act on a member or a balance the
 * admin did not see.
 */
export type PinnedLink = {
  accountId: string;
  accountLabel: string;
  userId: string;
  token: string;
  balance: string;
  warnings: readonly string[];
  /** One per confirm opening; sent again only when no answer came back. */
  key: string;
};

/** Pins a preview the server allowed; null for any answer the page must not act on. */
export function pinLink(
  preview: Preview<MyCashbackPreviewSummary>,
  key: string,
): PinnedLink | null {
  const summary = preview.summary;
  const verdict = summary.verdict;
  if (!verdict || !verdict.ok) return null;
  if (!preview.preview_token || !summary.subject_user_id) return null;
  return {
    accountId: summary.account.account_id,
    accountLabel: accountLabel(summary.account),
    userId: summary.subject_user_id,
    token: preview.preview_token,
    balance: summary.account.balance_thb,
    warnings: verdict.warnings,
    key,
  };
}

/** Exactly the DTO's six fields (MyCashbackAdjudicationDto); the API refuses any other. */
export function linkBody(
  pinned: PinnedLink,
  reason: string,
): ConfirmFields & { account_id: string; user_id: string } {
  return {
    account_id: pinned.accountId,
    user_id: pinned.userId,
    reason: reason.trim(),
    confirm: true,
    preview_token: pinned.token,
    idempotency_key: pinned.key,
  };
}

/** The one consequence line above the reason. */
export function linkConsequence(
  pinned: Pick<PinnedLink, "balance" | "userId">,
): string {
  return `Member ${pinned.userId} gets this account's balance of ${thbText(pinned.balance)}. They can then withdraw it; the other members cannot.`;
}

/** The green line once Link went through: past tense, says who. */
export function linkDoneWords(
  result: ApplyResult,
  pinned: Pick<PinnedLink, "accountLabel" | "userId">,
): string {
  if (result.replayed === true) {
    return `Account ${pinned.accountLabel} was already linked to member ${pinned.userId} by your first press. Saved in Platform activity.`;
  }
  return `You linked account ${pinned.accountLabel} to member ${pinned.userId}. Saved in Platform activity.`;
}

/** A 200 refusal from Link: the server's sentence when it sent one, else its code in words. */
export function linkRefusedWords(result: ApplyResult): string {
  return `Not linked: ${textOf(result.message) || refusalWords(result.refusal)}`;
}

/* ---------- Board 1A: the server search (#4195 BE-29) ---------- */

/**
 * A search the page will not send: longer than the API takes. Pass the
 * trimmed text the page sends; the API counts what it receives, before its
 * own trim. The words are the API's own. A blank search is no search, not a
 * problem.
 */
export function searchProblem(sent: string): string | null {
  return [...sent].length > ADMIN_V2_STRANDED_SEARCH_MAX_LENGTH
    ? ADMIN_V2_STRANDED_SEARCH_TOO_LONG_MESSAGE
    : null;
}

/** True when the API answered a search without applying it: the typed client throws these words. */
export function isSearchNotApplied(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === STRANDED_SEARCH_NOT_APPLIED_MESSAGE
  );
}

/** The line under the search results: their order, and the 200-row cut in words when more matched. */
export function searchLine(
  list: Pick<AdminV2StrandedAccountsResponse, "total" | "truncated">,
): string {
  if (!list.truncated) return "Largest balance first.";
  return `Largest balance first. More than ${ADMIN_V2_STRANDED_LIST_LIMIT} accounts match this search, so only the first ${ADMIN_V2_STRANDED_LIST_LIMIT} by account ID are listed.`;
}
