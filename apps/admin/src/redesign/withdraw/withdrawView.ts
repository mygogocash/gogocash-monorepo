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
 */
import { parseMarketFilter } from "@/lib/marketFilter";
import {
  parseWithdrawStatusFilter,
  type WithdrawStatusFilter,
} from "@/lib/withdrawStatusFilter";
import type { WithdrawQuery } from "@/types/api";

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

/** The address for a view and its filters; a filter a view does not use is dropped. */
export function withdrawHref(
  view: WithdrawView,
  filters: WithdrawFilters = {},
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
