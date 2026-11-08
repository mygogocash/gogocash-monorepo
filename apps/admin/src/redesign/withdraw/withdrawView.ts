/**
 * Which part of the Withdraw page is showing, read from and written to the
 * URL so every view is linkable and survives a refresh (the old page's rule
 * for `?status=` and `?market=`, #1890).
 *
 * - `/withdraw`: the overview, summary frames then All requests.
 * - `/withdraw?view=pending&tab=review|awaiting`: the Pending sub-page.
 * - `/withdraw?view=transferred&tab=all|bank|promptpay|crypto`: Transferred.
 *
 * `status`, `method` and `market` are the filter row's selects. Unknown
 * values are ignored, never guessed. Dashboard links (`/withdraw?status=…`)
 * land on the overview with that status picked.
 *
 * `size` is the pager's Show choice, 10 or 50 (#5812 review round 5, M1).
 * The default 25 is never written, so a link with no `size` reads 25 rows a
 * page, and anything else reads as 25.
 */
import { parseMarketFilter } from "@/lib/marketFilter";
import {
  parseWithdrawStatusFilter,
  type WithdrawStatusFilter,
} from "@/lib/withdrawStatusFilter";
import type { WithdrawQuery } from "@/types/api";

import { DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from "../ui/Pager";
import type { PayoutKind } from "./withdrawModel";

export type PendingTab = "review" | "awaiting";
export type TransferredTab = "all" | PayoutKind;

export type WithdrawView =
  | { view: "overview" }
  | { view: "pending"; tab: PendingTab }
  | { view: "transferred"; tab: TransferredTab };

export type WithdrawFilters = {
  status?: WithdrawStatusFilter;
  method?: PayoutKind;
  market?: string;
};

const METHODS: readonly PayoutKind[] = ["bank", "promptpay", "crypto"];

function parseMethod(value: string | null): PayoutKind | undefined {
  const normalized = value?.trim().toLowerCase();
  return METHODS.find((method) => method === normalized);
}

export function parseWithdrawView(params: URLSearchParams): WithdrawView {
  const view = params.get("view")?.trim().toLowerCase();
  const tab = params.get("tab")?.trim().toLowerCase();
  if (view === "pending") {
    return { view: "pending", tab: tab === "awaiting" ? "awaiting" : "review" };
  }
  if (view === "transferred") {
    return { view: "transferred", tab: parseMethod(tab ?? null) ?? "all" };
  }
  return { view: "overview" };
}

export function parseWithdrawFilters(params: URLSearchParams): WithdrawFilters {
  return {
    status: parseWithdrawStatusFilter(params.get("status")),
    method: parseMethod(params.get("method")),
    market: parseMarketFilter(params.get("market")),
  };
}

/**
 * The filters a view uses: Status on the overview only, Payout method on
 * every view but Transferred (its tabs are the method), Market everywhere.
 * A hand-typed `?view=pending&status=pending` filters nothing (#5812 review L3).
 */
export function viewFilters(
  view: WithdrawView,
  filters: WithdrawFilters,
): WithdrawFilters {
  return {
    ...(view.view === "overview" && filters.status
      ? { status: filters.status }
      : {}),
    ...(view.view !== "transferred" && filters.method
      ? { method: filters.method }
      : {}),
    ...(filters.market ? { market: filters.market } : {}),
  };
}

/** The address key for the pager's Show choice. */
export const PAGE_SIZE_KEY = "size";

/** `size`: one of Show's sizes, written exactly; anything else, or none, reads as 25. */
export function parseWithdrawPageSize(params: URLSearchParams): number {
  const raw = params.get(PAGE_SIZE_KEY);
  return (
    PAGE_SIZE_OPTIONS.find((size) => String(size) === raw) ?? DEFAULT_PAGE_SIZE
  );
}

/** The `size` to write for a page size: none for the default 25 or a size Show does not offer. */
export function withdrawPageSizeParam(size: number): number | null {
  return size !== DEFAULT_PAGE_SIZE && PAGE_SIZE_OPTIONS.includes(size)
    ? size
    : null;
}

/**
 * The address for a view, its filters and the Show size; a filter a view does
 * not use is dropped, and so is the default size.
 */
export function withdrawHref(
  view: WithdrawView,
  filters: WithdrawFilters = {},
  pageSize: number = DEFAULT_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  if (view.view !== "overview") {
    params.set("view", view.view);
    params.set("tab", view.tab);
  }
  const kept = viewFilters(view, filters);
  if (kept.status) params.set("status", kept.status);
  if (kept.method) params.set("method", kept.method);
  if (kept.market) params.set("market", kept.market);
  const size = withdrawPageSizeParam(pageSize);
  if (size !== null) params.set(PAGE_SIZE_KEY, String(size));
  const query = params.toString();
  return query ? `/withdraw?${query}` : "/withdraw";
}

/**
 * Every status that is not a settled payout. The Transferred list is "all
 * but these" (`excludeStatus`), as #3524 records: the list API has no
 * multi-status filter, and approved and paid (plus legacy `completed`) are
 * the settled states.
 */
export const NOT_TRANSFERRED_STATUSES = [
  "pending",
  "awaiting_payout_details",
  "rejected",
  "returned",
  "expired",
] as const;

/** The list request for a view, before search and paging. */
export function listQueryFor(
  view: WithdrawView,
  filters: WithdrawFilters,
): WithdrawQuery {
  const market = filters.market;
  if (view.view === "pending") {
    return {
      status: view.tab === "review" ? "pending" : "awaiting_payout_details",
      method: filters.method,
      market,
      // #3524: the request that has waited longest comes first.
      sort: "oldest",
    };
  }
  if (view.view === "transferred") {
    return {
      excludeStatus: NOT_TRANSFERRED_STATUSES.join(","),
      method: view.tab === "all" ? undefined : view.tab,
      market,
    };
  }
  return { status: filters.status, method: filters.method, market };
}
