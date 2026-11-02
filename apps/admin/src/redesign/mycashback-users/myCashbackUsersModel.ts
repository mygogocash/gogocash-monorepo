import {
  cutMoney2,
  type AdminV2MyCashbackUsersCounts,
} from "@gogocash/contracts";

import type {
  MyCashbackListSort,
  MyCashbackListStatus,
} from "@/lib/api/myCashbackUsersApi";
import type { MyCashbackResponse } from "@/types/user";

import { EMPTY_VALUE, formatMoney } from "../format";
import type { SummaryType } from "../ui/SummaryFrames";
import type { StatusTone } from "../ui/statusTones";

/**
 * One MyCashback account as `POST /admin/list-mycashback-users` sends it. The
 * row type says every field is there; old rows miss some, so the page reads
 * each one as optional.
 */
export type McbRow = Partial<MyCashbackResponse> & { _id: string };

/** The three frames, keyed by the list's own `status` values. */
export type McbFrame = keyof AdminV2MyCashbackUsersCounts;

/** The page's two sorts (board 1A): newest first or biggest balance. */
export type McbSort = Extract<MyCashbackListSort, "newest" | "balance">;

export type McbFilters = {
  /** Trimmed; "" is no search. */
  search: string;
  /** The pressed frame; "" shows every account. */
  status: McbFrame | "";
  sort: McbSort;
};

export const NO_FILTERS: McbFilters = {
  search: "",
  status: "",
  sort: "newest",
};

export const SORT_OPTIONS: readonly { value: McbSort; label: string }[] = [
  { value: "newest", label: "Newest first" },
  { value: "balance", label: "Biggest balance" },
];

/** A sort value from a select; anything else is newest first. */
export function parseSort(value: string): McbSort {
  return value === "balance" ? "balance" : "newest";
}

/** The caption under the list title: "Newest first." */
export function sortCaption(sort: McbSort): string {
  return sort === "balance" ? "Biggest balance first." : "Newest first.";
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** "Somsak Thongdee"; the email when the account has no name. */
export function accountName(row: McbRow): string {
  const name = [text(row.firstName), text(row.lastName)]
    .filter(Boolean)
    .join(" ");
  return name || text(row.email) || "No name";
}

export type McbStatus = {
  key: McbFrame;
  label: "Banned" | "Linked" | "Not linked";
  tone: StatusTone;
};

/**
 * The status in words. Banned comes first, whatever the link: it is rare and
 * it is what stops the account. Linked only when the server says a GoGoCash
 * member links to it (`users.mycashback_linked_ids`); a missing flag is Not
 * linked, never a link the database did not record.
 */
export function accountStatus(row: McbRow): McbStatus {
  if (row.banned === true) {
    return { key: "banned", label: "Banned", tone: "danger" };
  }
  if (row.hasLinkedGoGoCashUser === true) {
    return { key: "linked", label: "Linked", tone: "positive" };
  }
  return { key: "unlinked", label: "Not linked", tone: "neutral" };
}

export type McbBalanceLine = { currency: string; text: string };

const DECIMAL = /^-?\d+(?:\.\d+)?$/;

function amountOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && DECIMAL.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

/**
 * The balance per currency, as stored: `980.00 THB`, cut to 2 decimals and
 * never rounded. Currencies are never added together.
 */
export function accountBalanceLines(row: McbRow): McbBalanceLine[] {
  const lines = Array.isArray(row.balance) ? row.balance : [];
  return lines.map((line) => {
    const currency = text(line?.currency).toUpperCase() || "THB";
    const amount = amountOf(line?.amount);
    return {
      currency,
      text:
        amount === null
          ? EMPTY_VALUE
          : formatMoney(cutMoney2(amount), currency),
    };
  });
}

/**
 * The Balance cell: each currency that holds money, one per line; the first
 * currency when none does; a dash for an account with no balance row.
 */
export function accountListBalance(row: McbRow): string[] {
  const lines = Array.isArray(row.balance) ? row.balance : [];
  const shown = accountBalanceLines(row);
  const holding = shown.filter((_, index) => {
    const amount = amountOf(lines[index]?.amount);
    return amount !== null && cutMoney2(amount) !== 0;
  });
  if (holding.length > 0) return holding.map((line) => line.text);
  return shown.length > 0 ? [shown[0].text] : [EMPTY_VALUE];
}

/** The panel's subtitle: "MyCashback account · linked · 980.00 THB". */
export function accountSubtitle(row: McbRow): string {
  const status = accountStatus(row).label.toLowerCase();
  return ["MyCashback account", status, ...accountListBalance(row)].join(" · ");
}

/* ---------- The frames ---------- */

const COUNT = new Intl.NumberFormat("en-US");

const FRAMES: readonly {
  key: McbFrame;
  label: string;
  color: SummaryType["color"];
  sub?: string;
  title: string;
}[] = [
  {
    key: "linked",
    label: "Linked to a GoGoCash member",
    color: "mint",
    sub: "The member can withdraw in GoGoCash",
    title: "Show only linked accounts",
  },
  {
    key: "unlinked",
    label: "Not linked",
    color: "grey",
    title: "Show only accounts not linked",
  },
  {
    key: "banned",
    label: "Banned",
    color: "red",
    sub: "Cannot sign in or withdraw",
    title: "Show only banned accounts",
  },
];

function accounts(count: number) {
  return count === 1 ? "account" : "accounts";
}

/** The three frames; `counts` null draws them with a dash, never 0. */
export function frameTypes(
  counts: AdminV2MyCashbackUsersCounts | null,
): SummaryType[] {
  return FRAMES.map((frame) => {
    const count = counts?.[frame.key];
    const known = typeof count === "number" && Number.isFinite(count);
    return {
      key: frame.key,
      label: frame.label,
      color: frame.color,
      value: known ? COUNT.format(count) : EMPTY_VALUE,
      unit: accounts(known ? count : 0),
      sub: frame.sub,
      title: frame.title,
      pressedTitle: "Show every account",
    };
  });
}

/** The pressed frame for the status filter; none for every account. */
export function pressedFrame(status: McbFilters["status"]): McbFrame | null {
  return status || null;
}

/* ---------- The reads ---------- */

export type McbListQuery = {
  page: number;
  limit: number;
  search: string;
  sort: McbSort;
  status?: MyCashbackListStatus;
};

/** The list read: the page, the sort, and the frame only when one is pressed. */
export function listQuery(
  filters: McbFilters,
  page: number,
  limit: number,
): McbListQuery {
  const query: McbListQuery = {
    page,
    limit,
    search: filters.search,
    sort: filters.sort,
  };
  if (filters.status) query.status = filters.status;
  return query;
}

/**
 * The counts read: the search only. Each count sets its own status, so the
 * pressed frame is left out (picking a frame never zeroes the others) and the
 * sort does not change a count.
 */
export function summaryQuery(filters: McbFilters): { search?: string } {
  return filters.search ? { search: filters.search } : {};
}

const FRAME_EMPTY: Record<McbFrame, string> = {
  linked: "No account is linked to a GoGoCash member.",
  unlinked: "Every account is linked to a GoGoCash member.",
  banned: "No account is banned.",
};

export type McbEmptyCopy = { title: string; text: string; filtered: boolean };

/** Board 1C, or the list with no accounts at all. */
export function emptyCopy(filters: McbFilters): McbEmptyCopy {
  if (filters.search) {
    return {
      title: "No MyCashback account matches",
      text: `Nothing for "${filters.search}" in name, email, phone or MyCashback ID.`,
      filtered: true,
    };
  }
  if (filters.status) {
    return {
      title: "No MyCashback account matches",
      text: `${FRAME_EMPTY[filters.status]} Clear the filters to see every account.`,
      filtered: true,
    };
  }
  return {
    title: "No MyCashback accounts yet",
    text: "Accounts from the old MyCashback app show here.",
    filtered: false,
  };
}
