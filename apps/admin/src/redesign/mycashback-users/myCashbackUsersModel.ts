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
import { memberLinks } from "../member/memberLinks";
import { memberFullName, type MemberUser } from "../member/memberModel";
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

/** The longest search both reads take (the DTO's `@MaxLength(100)`). */
export const SEARCH_MAX_LENGTH = 100;

/**
 * A search cut to {@link SEARCH_MAX_LENGTH} characters, so a long paste or
 * link never turns into a 400 and the Could not load state. Cut by code point,
 * which never splits an emoji in two and never counts more than the server
 * does (it counts a surrogate pair as one character).
 */
export function capSearch(value: string): string {
  const chars = Array.from(value);
  return chars.length > SEARCH_MAX_LENGTH
    ? chars.slice(0, SEARCH_MAX_LENGTH).join("")
    : value;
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

const BANNED: McbStatus = { key: "banned", label: "Banned", tone: "danger" };
const LINKED: McbStatus = { key: "linked", label: "Linked", tone: "positive" };
const NOT_LINKED: McbStatus = {
  key: "unlinked",
  label: "Not linked",
  tone: "neutral",
};

/**
 * The status in words, one pill per fact. The link always shows: Linked only
 * when the server says a GoGoCash member links to it
 * (`users.mycashback_linked_ids`); a missing flag is Not linked, never a link
 * the database did not record. Banned comes first when set, but never hides
 * the link: the server reads the ban only when an account is claimed, so a
 * member already linked to a banned account can still withdraw its balance
 * (`checkWithdrawMyCashback` adds up every linked account).
 */
export function accountStatuses(row: McbRow): McbStatus[] {
  const link = row.hasLinkedGoGoCashUser === true ? LINKED : NOT_LINKED;
  return row.banned === true ? [BANNED, link] : [link];
}

export type McbBalanceLine = {
  currency: string;
  /**
   * The panel's row label: the currency, with "(2)" on a second line in the
   * same currency, so no two rows share a label (a blank currency is THB, so
   * `THB` and `""` are two THB lines).
   */
  label: string;
  /** `980.00 THB`, for a line that does not name the currency already. */
  text: string;
  /** `980.00`, beside a label that names the currency (board 1B). */
  amount: string;
};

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
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const currency = text(line?.currency).toUpperCase() || "THB";
    const nth = (seen.get(currency) ?? 0) + 1;
    seen.set(currency, nth);
    const label = nth === 1 ? currency : `${currency} (${nth})`;
    const amount = amountOf(line?.amount);
    if (amount === null) {
      return { currency, label, text: EMPTY_VALUE, amount: EMPTY_VALUE };
    }
    const cut = cutMoney2(amount);
    return {
      currency,
      label,
      text: formatMoney(cut, currency),
      // The guide's number with no code after it: `formatMoney` puts the code
      // after one space, so an empty code leaves only that space to trim.
      amount: formatMoney(cut, "").trim(),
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
  const statuses = accountStatuses(row).map((status) =>
    status.label.toLowerCase(),
  );
  return ["MyCashback account", ...statuses, ...accountListBalance(row)].join(
    " · ",
  );
}

/**
 * The page today's View info opens, `/withdraw/<mcbId>?from=mycashback`. The
 * server resolves the linked member from the stored link and shows the member,
 * the MyCashback wallet and the withdrawals; an account no member links to
 * opens as the MyCashback account alone.
 */
export function accountPageHref(mcbId: string): string {
  return memberLinks(mcbId, "mycashback", false).hub;
}

export type McbLinkedMember = { id: string; name: string };

/** The member link's words when the server sends no name and no username. */
const MEMBER_LINK_FALLBACK = "Open member profile";

/**
 * The member `POST /withdraw/list-check-admin/<mcbId>` resolved from the
 * stored link. The server sends a member's username, never a first or last
 * name (`buildWithdrawUserSummary`), so the link reads the username; with
 * none, it says what it opens rather than the bare word "Member". Null when
 * the server answers with the MyCashback account alone (`myCashbackOnly`): no
 * member links to it now, and the account is never shown as one.
 */
export function linkedMemberOf(
  detail: { user?: MemberUser | null; myCashbackOnly?: boolean } | undefined,
): McbLinkedMember | null {
  if (!detail || detail.myCashbackOnly === true) return null;
  const user = detail.user;
  const id = text(user?._id);
  if (!id) return null;
  const name = memberFullName(user).trim() || text(user?.username);
  return { id, name: name || MEMBER_LINK_FALLBACK };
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
    // What the server enforces on a ban: a claim skips the account. It does
    // not stop a member already linked to it from withdrawing its balance.
    key: "banned",
    label: "Banned",
    color: "red",
    sub: "Cannot be claimed by a member",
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

/** The accounts a pressed frame shows: "Nothing for X among <these>." */
const FRAME_AMONG: Record<McbFrame, string> = {
  linked: "linked accounts",
  unlinked: "accounts not linked",
  banned: "banned accounts",
};

export type McbEmptyCopy = {
  title: string;
  text: string;
  /**
   * The way out: "search" is board 1C's Clear search (the search only; a
   * pressed frame stays pressed on screen), "filters" the kit's Clear filters
   * (the frame), null for a list with no accounts at all.
   */
  clear: "search" | "filters" | null;
  /**
   * A search under a pressed frame: "Show every status" lets go of the frame
   * and keeps the search, since the search can match accounts the frame
   * hides. It shows beside Clear search.
   */
  showEveryStatus: boolean;
};

/** Board 1C, or the list with no accounts at all. */
export function emptyCopy(filters: McbFilters): McbEmptyCopy {
  if (filters.search && filters.status) {
    // The frames count the search over every status, so "nothing for X" here
    // would contradict them: name the frame that hides the rest.
    return {
      title: "No MyCashback account matches",
      text: `Nothing for "${filters.search}" among ${FRAME_AMONG[filters.status]}. Show every status to search every account.`,
      clear: "search",
      showEveryStatus: true,
    };
  }
  if (filters.search) {
    return {
      title: "No MyCashback account matches",
      text: `Nothing for "${filters.search}" in name, email, phone or MyCashback ID.`,
      clear: "search",
      showEveryStatus: false,
    };
  }
  if (filters.status) {
    return {
      title: "No MyCashback account matches",
      text: `${FRAME_EMPTY[filters.status]} Clear the filters to see every account.`,
      clear: "filters",
      showEveryStatus: false,
    };
  }
  return {
    title: "No MyCashback accounts yet",
    text: "Accounts from the old MyCashback app show here.",
    clear: null,
    showEveryStatus: false,
  };
}
